"""Backup snapshot privacy (feature 48, AST-13).

The local refresh snapshot keeps assistant table definitions and audit
metadata but never transcript content, so a restore starts with no assistant
history. One test inspects both ``pg_dump`` argument lists in the real refresh
script; the other executes the same dump/restore exclusions against dedicated
test databases, never the development database.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import psycopg
import pytest
from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

_BACKEND_DIR = Path(__file__).resolve().parents[3]
_REPO_ROOT = _BACKEND_DIR.parent
_SCRIPT_PATH = _REPO_ROOT / "scripts" / "refresh-local-db.ps1"
_EXCLUDE_FLAGS = (
    "--exclude-table-data=public.assistant_conversation",
    "--exclude-table-data=public.assistant_message",
)
_CANARY = "CANARY-AST13-transcript-content"


def test_AST_13_refresh_script_snapshot_branches_exclude_assistant_transcripts() -> None:
    """Both pg_dump argument lists carry the documented exclusion flags."""

    script = _SCRIPT_PATH.read_text(encoding="utf-8")

    assert "AST-13" in script, "the snapshot command must document the exclusion flags"
    dump_lines = [line for line in script.splitlines() if "'-Fc'" in line]
    assert len(dump_lines) == 2, "expected both pg_dump argument lists in the snapshot function"
    for line in dump_lines:
        for flag in _EXCLUDE_FLAGS:
            assert f"'{flag}'" in line, f"{flag} missing from a pg_dump argument list"


def _resolve_pg_tool(name: str) -> str | None:
    """Find a PostgreSQL client tool the way the refresh script does."""

    found = shutil.which(name)
    if found:
        return found
    program_files = os.environ.get("PROGRAMFILES")
    if not program_files:
        return None
    root = Path(program_files) / "PostgreSQL"
    if not root.is_dir():
        return None

    def version_key(path: Path) -> int:
        head = path.name.split(".", 1)[0]
        return int(head) if head.isdigit() else 0

    directories = (entry for entry in root.iterdir() if entry.is_dir())
    for directory in sorted(directories, key=version_key, reverse=True):
        candidate = directory / "bin" / f"{name}.exe"
        if candidate.is_file():
            return str(candidate)
    return None


def _maintenance_connect(url: str) -> Any:
    parts = make_url(url)
    last_error: Exception | None = None
    for maintenance_database in ("postgres", "template1"):
        try:
            return psycopg.connect(
                dbname=maintenance_database,
                host=parts.host,
                port=parts.port,
                user=parts.username,
                password=parts.password,
                autocommit=True,
            )
        except psycopg.OperationalError as exc:  # pragma: no cover - environment failure
            last_error = exc
    raise AssertionError(f"cannot reach a maintenance database: {last_error}")


def _recreate_database(url: str, name: str) -> None:
    with _maintenance_connect(url) as connection, connection.cursor() as cursor:
        cursor.execute(
            sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name))
        )
        cursor.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))


def _drop_database(url: str, name: str) -> None:
    with _maintenance_connect(url) as connection, connection.cursor() as cursor:
        cursor.execute(
            sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name))
        )


def _run_pg(executable: str, arguments: list[str], password: str | None) -> None:
    environment = {**os.environ}
    if password:
        environment["PGPASSWORD"] = password
    result = subprocess.run(
        [executable, *arguments], capture_output=True, text=True, env=environment, check=False
    )
    assert result.returncode == 0, f"{executable} failed: {result.stderr}"


def test_AST_13_dump_restore_excludes_assistant_history(test_database_url: str) -> None:
    """A real dump/restore keeps definitions and audit rows but no history."""

    pg_dump = _resolve_pg_tool("pg_dump")
    pg_restore = _resolve_pg_tool("pg_restore")
    if pg_dump is None or pg_restore is None:
        pytest.skip("pg_dump/pg_restore are not available on this machine")

    from alembic import command
    from alembic.config import Config

    from app.core.config import get_settings

    parts = make_url(test_database_url)
    assert parts.database is not None
    # Dedicated databases derived from the test database name: never the
    # development database, and unique per pytest-xdist worker.
    source_name = f"{parts.database}_dumpsrc"
    target_name = f"{parts.database}_dumpdst"
    source_url = parts.set(database=source_name).render_as_string(hide_password=False)
    target_url = parts.set(database=target_name).render_as_string(hide_password=False)
    host = parts.host or "localhost"
    port = str(parts.port or 5432)
    dump_file = Path(os.environ.get("TEMP", ".")) / f"{source_name}.dump"
    user_arguments = ["-U", parts.username] if parts.username else []

    _recreate_database(test_database_url, source_name)
    _recreate_database(test_database_url, target_name)
    try:
        dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
        os.environ["WAREHOUSE2_DATABASE_URL"] = source_url
        get_settings.cache_clear()
        try:
            config = Config(str(_BACKEND_DIR / "alembic.ini"))
            config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
            command.upgrade(config, "head")
        finally:
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()

        source = create_engine(source_url)
        try:
            with source.begin() as connection:
                connection.execute(
                    text(
                        "INSERT INTO app_user (id, login, display_name, password_hash, "
                        "assistant_context) VALUES (gen_random_uuid(), 'ast13', 'AST13 User', "
                        "'not-a-hash', 'my preference')"
                    )
                )
                connection.execute(
                    text(
                        "INSERT INTO assistant_conversation (id, owner_user_id, title) "
                        "SELECT gen_random_uuid(), id, 'Snapshot check' FROM app_user "
                        "WHERE login = 'ast13'"
                    )
                )
                connection.execute(
                    text(
                        "INSERT INTO assistant_message "
                        "(id, conversation_id, turn_id, role, content) "
                        "SELECT gen_random_uuid(), c.id, gen_random_uuid(), 'user', :canary "
                        "FROM assistant_conversation AS c "
                        "JOIN app_user AS u ON u.id = c.owner_user_id WHERE u.login = 'ast13'"
                    ),
                    {"canary": _CANARY},
                )
                connection.execute(
                    text(
                        "INSERT INTO assistant_usage_counter "
                        "(id, scope, scope_id, window_kind, window_start, reserved_tokens) "
                        "SELECT gen_random_uuid(), 'actor', id, 'day', now(), 42 "
                        "FROM app_user WHERE login = 'ast13'"
                    )
                )
                connection.execute(
                    text(
                        "INSERT INTO audit_event (actor, action, entity_type, entity_id, reason) "
                        "VALUES ('system', 'assistant.test_snapshot', 'assistant_conversation', "
                        "'snapshot-check', 'AST-13 evidence')"
                    )
                )
        finally:
            source.dispose()

        _run_pg(
            pg_dump,
            [
                "-h",
                host,
                "-p",
                port,
                *user_arguments,
                "-d",
                source_name,
                "-Fc",
                "-f",
                str(dump_file),
                *_EXCLUDE_FLAGS,
            ],
            parts.password,
        )
        _run_pg(
            pg_restore,
            ["-h", host, "-p", port, *user_arguments, "-d", target_name, str(dump_file)],
            parts.password,
        )

        target = create_engine(target_url)
        try:
            with target.connect() as connection:
                tables = {
                    row.table_name
                    for row in connection.execute(
                        text(
                            "SELECT table_name FROM information_schema.tables "
                            "WHERE table_schema = 'public'"
                        )
                    )
                }
                conversation_rows = connection.execute(
                    text("SELECT count(*) FROM assistant_conversation")
                ).scalar_one()
                message_rows = connection.execute(
                    text("SELECT count(*) FROM assistant_message")
                ).scalar_one()
                counter_rows = connection.execute(
                    text("SELECT count(*) FROM assistant_usage_counter")
                ).scalar_one()
                audit_rows = connection.execute(
                    text(
                        "SELECT count(*) FROM audit_event WHERE action = 'assistant.test_snapshot'"
                    )
                ).scalar_one()
                context = connection.execute(
                    text("SELECT assistant_context FROM app_user WHERE login = 'ast13'")
                ).scalar_one()
        finally:
            target.dispose()

        # Table definitions survive; transcript rows do not.
        assert {"assistant_conversation", "assistant_message", "assistant_usage_counter"} <= tables
        assert conversation_rows == 0
        assert message_rows == 0
        # Content-free counter rows are not transcript history and survive.
        assert counter_rows == 1
        # Audit metadata and the rest of the system survive unchanged.
        assert audit_rows == 1
        assert context == "my preference"
    finally:
        _drop_database(test_database_url, source_name)
        _drop_database(test_database_url, target_name)
        if dump_file.exists():
            dump_file.unlink()
