"""Migration 20261229_0075 round trips (feature 48 slice 1).

Every destructive round trip runs only against the dedicated test database
selected by the shared fixtures.
"""

from __future__ import annotations

import os
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

_BACKEND_DIR = Path(__file__).resolve().parents[3]
PREVIOUS_REVISION = "20261229_0074"

ASSISTANT_TABLES = ("assistant_conversation", "assistant_message", "assistant_usage_counter")


def _alembic_config() -> Config:
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def _url_tables(url: str) -> set[str]:
    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
                )
            )
            return {row.table_name for row in rows}
    finally:
        engine.dispose()


def _column_types(url: str, table: str) -> dict[str, str]:
    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT column_name, data_type FROM information_schema.columns "
                    "WHERE table_schema = 'public' AND table_name = :table"
                ),
                {"table": table},
            )
            return {row.column_name: row.data_type for row in rows}
    finally:
        engine.dispose()


def test_assistant_migration_upgrades_from_empty(test_database_url: str) -> None:
    """The whole chain from base adds exactly the assistant foundation."""

    from app.core.config import get_settings

    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    try:
        command.downgrade(config, "base")
        command.upgrade(config, "head")

        assert set(ASSISTANT_TABLES) <= _url_tables(test_database_url)
        user_columns = _column_types(test_database_url, "app_user")
        assert user_columns.get("assistant_context") == "character varying"
        message_columns = _column_types(test_database_url, "assistant_message")
        assert message_columns.get("role") == "character varying"
        assert message_columns.get("content") == "text"
        assert message_columns.get("stats") == "jsonb"
        assert message_columns.get("tool_calls") == "jsonb"
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_assistant_migration_upgrades_from_previous_revision(test_database_url: str) -> None:
    """Rows written before the migration keep working and get a blank context."""

    from app.core.config import get_settings

    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, PREVIOUS_REVISION)
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO app_user (id, login, display_name, password_hash) "
                    "VALUES (gen_random_uuid(), 'pre-0075', 'Pre Migration', 'not-a-hash')"
                )
            )

        command.upgrade(config, "head")

        assert set(ASSISTANT_TABLES) <= _url_tables(test_database_url)
        with engine.connect() as connection:
            context = connection.execute(
                text("SELECT assistant_context FROM app_user WHERE login = 'pre-0075'")
            ).scalar_one()
        assert context == ""
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_assistant_migration_downgrade_drops_only_assistant_storage(
    test_database_url: str,
) -> None:
    """Downgrade drops the three tables and the column, nothing else."""

    from app.core.config import get_settings

    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "base")
        command.upgrade(config, PREVIOUS_REVISION)
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO app_user (id, login, display_name, password_hash) "
                    "VALUES (gen_random_uuid(), 'survivor', 'Surviving User', 'not-a-hash')"
                )
            )
        command.upgrade(config, "head")
        with engine.begin() as connection:
            owner = connection.execute(
                text("SELECT id FROM app_user WHERE login = 'survivor'")
            ).scalar_one()
            connection.execute(
                text(
                    "INSERT INTO assistant_conversation (id, owner_user_id, title) "
                    "VALUES (gen_random_uuid(), :owner, 'A stored transcript')"
                ),
                {"owner": owner},
            )
            connection.execute(
                text(
                    "INSERT INTO assistant_message "
                    "(id, conversation_id, turn_id, role, content) "
                    "SELECT gen_random_uuid(), id, gen_random_uuid(), 'user', 'secret question' "
                    "FROM assistant_conversation WHERE owner_user_id = :owner"
                ),
                {"owner": owner},
            )
            connection.execute(
                text(
                    "INSERT INTO assistant_usage_counter "
                    "(id, scope, scope_id, window_kind, window_start, reserved_tokens) "
                    "VALUES (gen_random_uuid(), 'actor', :owner, 'day', now(), 42)"
                ),
                {"owner": owner},
            )

        command.downgrade(config, PREVIOUS_REVISION)

        tables = _url_tables(test_database_url)
        assert not (set(ASSISTANT_TABLES) & tables)
        assert "assistant_context" not in _column_types(test_database_url, "app_user")
        with engine.connect() as connection:
            survivors = (
                connection.execute(text("SELECT login FROM app_user WHERE login = 'survivor'"))
                .scalars()
                .all()
            )
        assert list(survivors) == ["survivor"]
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_AST_11_usage_counter_schema_is_content_free(platform_engine: Engine) -> None:
    """The counter table holds only scope/window keys, counters and timestamps."""

    del platform_engine  # the fixture migrates the dedicated test database to head
    url = os.environ["WAREHOUSE2_TEST_DATABASE_URL"]
    columns = _column_types(url, "assistant_usage_counter")

    assert set(columns) == {
        "id",
        "scope",
        "scope_id",
        "window_kind",
        "window_start",
        "reserved_tokens",
        "used_tokens",
        "reconciled_at",
        "created_at",
        "updated_at",
    }
    # Token counts and reservations are exact integers, never floats.
    assert columns["reserved_tokens"] == "bigint"
    assert columns["used_tokens"] == "bigint"
    assert columns["window_start"] == "timestamp with time zone"
    assert columns["reconciled_at"] == "timestamp with time zone"
