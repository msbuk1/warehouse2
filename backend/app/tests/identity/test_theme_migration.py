"""Theme migrations 0049-0051 and the preference migrations 0053, 0058 and 0064."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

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

        command.upgrade(config, "20261217_0050")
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


def test_20261220_0051_business_themes_migration_and_downgrade(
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
        command.downgrade(config, "20261217_0050")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE app_user CASCADE"))
            connection.execute(
                text(
                    "INSERT INTO app_user "
                    "(id, login, display_name, password_hash, theme) VALUES "
                    "(gen_random_uuid(), 'mig-meridian', 'Mig Meridian', "
                    "'migration-test-hash', 'meridian'), "
                    "(gen_random_uuid(), 'mig-null', 'Mig Null', "
                    "'migration-test-hash', NULL)"
                )
            )

        command.upgrade(config, "20261220_0051")
        with engine.connect() as connection:
            themes = {
                row[0]: row[1]
                for row in connection.execute(text("SELECT login, theme FROM app_user"))
            }
        assert themes == {"mig-meridian": "cobalt", "mig-null": None}

        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO app_user "
                    "(id, login, display_name, password_hash, theme) VALUES "
                    "(gen_random_uuid(), 'mig-petrol', 'Mig Petrol', "
                    "'migration-test-hash', 'petrol')"
                )
            )

        insert_theme = text(
            "INSERT INTO app_user "
            "(id, login, display_name, password_hash, theme) VALUES "
            "(gen_random_uuid(), :login, 'Mig Bad', 'migration-test-hash', :theme)"
        )
        for rejected in (
            "meridian",
            "as400",
            "classic",
            "nord",
            "gruvbox",
            "solarized",
            "not-a-theme",
        ):
            with pytest.raises(IntegrityError), engine.begin() as connection:
                connection.execute(
                    insert_theme,
                    {"login": f"mig-bad-{rejected}", "theme": rejected},
                )

        command.downgrade(config, "20261217_0050")
        with engine.connect() as connection:
            themes = {
                row[0]: row[1]
                for row in connection.execute(text("SELECT login, theme FROM app_user"))
            }
            definition = connection.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conrelid = 'app_user'::regclass "
                    "AND conname LIKE '%theme_allowed'"
                )
            ).scalar_one()
        assert themes == {
            "mig-meridian": "meridian",
            "mig-null": None,
            "mig-petrol": "meridian",
        }
        assert "'meridian'" in definition
        assert "'cobalt'" not in definition
        assert "'petrol'" not in definition

        for rejected in ("cobalt", "petrol", "classic"):
            with pytest.raises(IntegrityError), engine.begin() as connection:
                connection.execute(
                    insert_theme,
                    {"login": f"mig-restored-{rejected}", "theme": rejected},
                )
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_UI_01_20261226_0053_saved_preferences_migration_and_downgrade(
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
    insert_user = text(
        "INSERT INTO app_user (id, login, display_name, password_hash, theme, theme_mode) "
        "VALUES (gen_random_uuid(), :login, 'Mig User', 'migration-test-hash', :theme, :mode)"
    )

    def saved() -> dict[str, tuple[str | None, str | None]]:
        with engine.connect() as connection:
            rows = connection.execute(text("SELECT login, theme, theme_mode FROM app_user"))
            return {row[0]: (row[1], row[2]) for row in rows}

    existing = {
        "mig-cobalt": ("cobalt", "light"),
        "mig-petrol": ("petrol", "dark"),
        "mig-null": (None, None),
    }
    try:
        command.downgrade(config, "20261225_0052")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE app_user CASCADE"))
            for login, (theme, mode) in existing.items():
                connection.execute(insert_user, {"login": login, "theme": theme, "mode": mode})

        command.upgrade(config, "20261226_0053")
        assert saved() == existing
        with engine.begin() as connection:
            assert set(connection.scalars(text("SELECT density FROM app_user"))) == {None}
            for theme in ("standard", "colour-blind"):
                connection.execute(
                    insert_user, {"login": f"mig-{theme}", "theme": theme, "mode": "light"}
                )
            connection.execute(text("UPDATE app_user SET density = 'compact'"))
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(insert_user, {"login": "mig-bad", "theme": "nord", "mode": None})
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(text("UPDATE app_user SET density = 'tiny'"))

        command.downgrade(config, "20261225_0052")
        assert saved() == {
            **existing,
            "mig-standard": ("cobalt", "light"),
            "mig-colour-blind": ("cobalt", "light"),
        }
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_UI_01_20261227_0058_modern_themes_migration_and_downgrade(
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
    insert_user = text(
        "INSERT INTO app_user (id, login, display_name, password_hash, theme, theme_mode) "
        "VALUES (gen_random_uuid(), :login, 'Mig User', 'migration-test-hash', :theme, :mode)"
    )

    def saved() -> dict[str, tuple[str | None, str | None]]:
        with engine.connect() as connection:
            rows = connection.execute(text("SELECT login, theme, theme_mode FROM app_user"))
            return {row[0]: (row[1], row[2]) for row in rows}

    try:
        command.downgrade(config, "20261226_0057")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE app_user CASCADE"))
            for login, theme, mode in (
                ("mig-cobalt", "cobalt", "light"),
                ("mig-petrol", "petrol", "dark"),
                ("mig-new", "colour-blind", "light"),
                ("mig-null", None, None),
            ):
                connection.execute(insert_user, {"login": login, "theme": theme, "mode": mode})

        command.upgrade(config, "20261227_0058")
        assert saved() == {
            "mig-cobalt": ("standard", "light"),
            "mig-petrol": ("standard", "dark"),
            "mig-new": ("colour-blind", "light"),
            "mig-null": (None, "dark"),
        }
        for retired in ("cobalt", "petrol"):
            with pytest.raises(IntegrityError), engine.begin() as connection:
                connection.execute(
                    insert_user, {"login": f"mig-bad-{retired}", "theme": retired, "mode": None}
                )

        command.downgrade(config, "20261226_0057")
        assert saved() == {
            "mig-cobalt": ("cobalt", "light"),
            "mig-petrol": ("cobalt", "dark"),
            "mig-new": ("cobalt", "light"),
            "mig-null": (None, "dark"),
        }
        with engine.begin() as connection:
            connection.execute(insert_user, {"login": "mig-ok", "theme": "petrol", "mode": None})
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_INS_02_20261228_0064_inspector_setting_migration_and_downgrade(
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
    setting = text("SELECT inspector_enabled FROM app_user")
    try:
        command.downgrade(config, "20261228_0063")
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE app_user CASCADE"))
            connection.execute(
                text(
                    "INSERT INTO app_user (id, login, display_name, password_hash) "
                    "VALUES (gen_random_uuid(), 'mig-user', 'Mig User', 'migration-test-hash')"
                )
            )

        command.upgrade(config, "20261228_0064")
        with engine.connect() as connection:
            assert connection.scalars(setting).all() == [False]

        command.downgrade(config, "20261228_0063")
        with engine.connect() as connection:
            assert connection.scalars(text("SELECT login FROM app_user")).all() == ["mig-user"]
            with pytest.raises(ProgrammingError):
                connection.execute(setting)
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
