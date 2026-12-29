"""Migration test for custom labels (feature 38, stage 2)."""

from __future__ import annotations

import os

from sqlalchemy import Engine, create_engine, inspect, text

from app.tests.identity.test_theme_migration import _alembic_config


def test_20261229_0074_custom_labels_migration_and_downgrade(
    test_database_url: str, platform_engine: Engine
) -> None:
    from alembic import command

    from app.core.config import get_settings

    _ = platform_engine
    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "20261228_0073")
        assert "label_text" not in inspect(engine).get_table_names()
        assert "language" not in {c["name"] for c in inspect(engine).get_columns("app_user")}

        command.upgrade(config, "20261229_0074")
        with engine.connect() as connection:
            rows = connection.execute(text("SELECT code, is_active FROM label_language")).all()
        assert [tuple(row) for row in rows] == [("en", True)]
    finally:
        try:
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
