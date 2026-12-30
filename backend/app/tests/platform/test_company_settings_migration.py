"""Migration test for company settings (UI-08)."""

from __future__ import annotations

import os

from sqlalchemy import Engine, create_engine, inspect, text

from app.tests.identity.test_theme_migration import _alembic_config


def test_20261230_0077_company_setting_migration_and_downgrade(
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
        command.downgrade(config, "20261229_0076")
        assert "company_setting" not in inspect(engine).get_table_names()

        command.upgrade(config, "20261230_0077")
        with engine.connect() as connection:
            rows = connection.execute(text("SELECT id, help_url, version FROM company_setting"))
            assert [tuple(row) for row in rows] == [(1, None, 1)]
    finally:
        try:
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
