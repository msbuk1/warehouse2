"""Migration test for budgets (feature 26)."""

from __future__ import annotations

import os

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, create_engine, inspect

from app.models import Base
from app.tests.identity.test_theme_migration import _alembic_config


def test_20261230_0078_budgets_migration_and_downgrade(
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
        command.downgrade(config, "20261230_0077")
        assert not {"budget", "budget_line"} & set(inspect(engine).get_table_names())

        command.upgrade(config, "20261230_0078")
        with engine.connect() as connection:
            differences = compare_metadata(MigrationContext.configure(connection), Base.metadata)
        assert [item for item in differences if "budget" in str(item)] == []
    finally:
        try:
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
