"""Migrations 20261217_0049 (MERIDIAN key) and 0050 (MERIDIAN-only theme)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

_BACKEND_DIR = Path(__file__).resolve().parents[3]


def _alembic_config() -> Any:
    from alembic.config import Config

    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def test_20261217_0049_meridian_theme_migration_and_downgrade(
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
        command.downgrade(config, "20261217_0048")
        with engine.begin() as connection:
            connection.execute(
                text("TRUNCATE app_user CASCADE"),
            )
            connection.execute(
                text(
                    "INSERT INTO app_user "
                    "(id, login, display_name, password_hash, theme) VALUES "
                    "(gen_random_uuid(), 'mig-meridian', 'Mig Meridian', "
                    "'migration-test-hash', NULL), "
                    "(gen_random_uuid(), 'mig-classic', 'Mig Classic', "
                    "'migration-test-hash', 'classic')"
                )
            )

        command.upgrade(config, "20261217_0049")
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE app_user SET theme = 'meridian' WHERE login = 'mig-meridian'")
            )
        with engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT theme FROM app_user WHERE login = 'mig-meridian'")
                ).scalar_one()
                == "meridian"
            )

        command.downgrade(config, "20261217_0048")
        with engine.connect() as connection:
            themes = {
                row[0]: row[1]
                for row in connection.execute(text("SELECT login, theme FROM app_user"))
            }
        assert themes == {"mig-meridian": None, "mig-classic": "classic"}
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text("UPDATE app_user SET theme = 'meridian' WHERE login = 'mig-classic'")
            )

        command.upgrade(config, "20261217_0049")
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE app_user SET theme = 'meridian' WHERE login = 'mig-meridian'")
            )
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_20261217_0050_meridian_only_theme_migration_and_downgrade(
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
        command.downgrade(config, "20261217_0049")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE app_user CASCADE"))
            connection.execute(
                text(
                    "INSERT INTO app_user "
                    "(id, login, display_name, password_hash, theme) VALUES "
                    "(gen_random_uuid(), 'mig-classic', 'Mig Classic', "
                    "'migration-test-hash', 'classic'), "
                    "(gen_random_uuid(), 'mig-nord', 'Mig Nord', "
                    "'migration-test-hash', 'nord'), "
                    "(gen_random_uuid(), 'mig-meridian', 'Mig Meridian', "
                    "'migration-test-hash', 'meridian'), "
                    "(gen_random_uuid(), 'mig-null', 'Mig Null', "
                    "'migration-test-hash', NULL)"
                )
            )

        command.upgrade(config, "head")
        with engine.connect() as connection:
            themes = {
                row[0]: row[1]
                for row in connection.execute(text("SELECT login, theme FROM app_user"))
            }
        assert themes == {
            "mig-classic": "meridian",
            "mig-nord": "meridian",
            "mig-meridian": "meridian",
            "mig-null": None,
        }

        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO app_user "
                    "(id, login, display_name, password_hash, theme) VALUES "
                    "(gen_random_uuid(), 'mig-bad', 'Mig Bad', "
                    "'migration-test-hash', 'classic')"
                )
            )
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE app_user SET theme = 'meridian' WHERE login = 'mig-null'")
            )
        with engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT theme FROM app_user WHERE login = 'mig-null'")
                ).scalar_one()
                == "meridian"
            )

        command.downgrade(config, "20261217_0049")
        with engine.connect() as connection:
            definition = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conrelid = 'app_user'::regclass "
                    "AND conname LIKE '%theme_allowed'"
                )
            ).scalar_one()
        for value in ("as400", "classic", "nord", "gruvbox", "solarized", "meridian"):
            assert f"'{value}'" in definition, value

        with engine.begin() as connection:
            connection.execute(
                text("UPDATE app_user SET theme = 'classic' WHERE login = 'mig-classic'")
            )
            connection.execute(
                text("UPDATE app_user SET theme = 'solarized' WHERE login = 'mig-nord'")
            )
        with engine.connect() as connection:
            restored = {
                row[0]: row[1]
                for row in connection.execute(text("SELECT login, theme FROM app_user"))
            }
        assert restored == {
            "mig-classic": "classic",
            "mig-nord": "solarized",
            "mig-meridian": "meridian",
            "mig-null": "meridian",
        }
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
