"""Shared pytest fixtures.

The application suite is deliberately DB-free: the process settings point at a
dummy URL so no test can accidentally talk to the development database.
Database-backed platform tests use ``platform_engine`` and friends, which run
Alembic against a dedicated test database selected by
``WAREHOUSE2_TEST_DATABASE_URL`` (derived from the development URL only to
change the database name to ``warehouse2_test``).
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.engine import make_url

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_DUMMY_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"


def _dotenv_database_url() -> str | None:
    env_file = _BACKEND_DIR / ".env"
    if not env_file.exists():
        return None
    for line in env_file.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        name, value = stripped.split("=", 1)
        if name.strip() == "WAREHOUSE2_DATABASE_URL":
            return value.strip().strip('"').strip("'")
    return None


def _dedicated_test_url(development_url: str) -> str:
    url = make_url(development_url)
    if url.database is None:
        raise RuntimeError("The development database URL must include a database name.")
    if url.database.endswith("_test"):
        raise RuntimeError(
            "WAREHOUSE2_DATABASE_URL points at a test database; set the development "
            "database URL before running tests."
        )
    return url.set(database=f"{url.database}_test").render_as_string(hide_password=False)


_explicit_test_url = os.environ.get("WAREHOUSE2_TEST_DATABASE_URL")
_development_url = os.environ.get("WAREHOUSE2_DATABASE_URL") or _dotenv_database_url()

if _explicit_test_url:
    _test_url = _explicit_test_url
elif _development_url:
    _test_url = _dedicated_test_url(_development_url)
else:
    _test_url = _DUMMY_URL

if _development_url and make_url(_test_url).database == make_url(_development_url).database:
    raise RuntimeError(
        "Tests refuse to run against the development database. "
        "Set WAREHOUSE2_TEST_DATABASE_URL to a dedicated test database."
    )

os.environ["WAREHOUSE2_TEST_DATABASE_URL"] = _test_url
os.environ["WAREHOUSE2_DATABASE_URL"] = _DUMMY_URL
os.environ["WAREHOUSE2_ENVIRONMENT"] = "test"

from app.core.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.main import create_app  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_settings_cache() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture()
def app() -> Iterator[FastAPI]:
    application = create_app()
    yield application
    application.dependency_overrides.clear()


@pytest.fixture()
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(scope="session")
def test_database_url() -> str:
    """The dedicated test database URL, never the development database."""

    return _test_url


@pytest.fixture(scope="session")
def platform_engine() -> Iterator[Engine]:
    """Migrate and return an engine for the dedicated test database."""

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    from app.core.config import get_settings as settings_factory

    test_url = os.environ["WAREHOUSE2_TEST_DATABASE_URL"]
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    test_database = make_url(test_url).database
    development_database = make_url(_development_url).database if _development_url else None
    if development_database is not None and test_database == development_database:
        raise RuntimeError("Tests must not use the development database.")
    if test_database is None or not test_database.endswith("_test"):
        raise RuntimeError("The dedicated test database name must end with '_test'.")

    os.environ["WAREHOUSE2_DATABASE_URL"] = test_url
    settings_factory.cache_clear()
    try:
        config = Config(str(_BACKEND_DIR / "alembic.ini"))
        config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
        command.downgrade(config, "base")
        command.upgrade(config, "head")
    finally:
        os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
        settings_factory.cache_clear()

    engine = create_engine(test_url, pool_pre_ping=True)
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment failure
        pytest.fail(
            "The dedicated test database is unavailable. Create warehouse2_test and "
            f"set WAREHOUSE2_TEST_DATABASE_URL. ({exc.__class__.__name__})"
        )
    yield engine
    engine.dispose()
