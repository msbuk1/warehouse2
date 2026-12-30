"""Shared pytest fixtures.

The application suite is deliberately DB-free: the process settings point at a
dummy URL so no test can accidentally talk to the development database.
Database-backed platform tests use ``platform_engine`` and friends, which run
Alembic against a dedicated test database selected by
``WAREHOUSE2_TEST_DATABASE_URL`` (derived from the development URL only to
change the database name to ``warehouse2_test``).

Under pytest-xdist each worker process appends its worker id (``gw0``, ``gw1``,
...) to the test database name — ``warehouse2_test`` becomes
``warehouse2_test_gw0`` .. ``warehouse2_test_gwN`` — so parallel workers never
share fixtures. The suffix is applied right after the URL is determined and
before the development/test guard; plain pytest and the dummy URL (DB-free
mode) are never suffixed. Both session fixtures that hand out the URL create
the database on first use from an AUTOCOMMIT maintenance connection, because a
worker's first database touch may be a migration test that never requests
``platform_engine``.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.errors import InsufficientPrivilege
from sqlalchemy import Engine, text
from sqlalchemy.engine import make_url

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_DUMMY_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"
_TEST_DATABASE_NAME = re.compile(r".+_test(_gw\d+)?")
_WORKER_DATABASE_NAME = re.compile(r".+_test_gw\d+")
_WORKER_ID = re.compile(r"gw\d+")


def _is_test_database_name(name: str | None) -> bool:
    """True for ``*_test`` (plain pytest) and ``*_test_gwN`` (xdist worker)."""
    return name is not None and _TEST_DATABASE_NAME.fullmatch(name) is not None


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
    if _is_test_database_name(url.database):
        raise RuntimeError(
            "WAREHOUSE2_DATABASE_URL points at a test database (the name matches "
            "'.+_test' or '.+_test_gw<NN>'); set the development database URL "
            "before running tests."
        )
    return url.set(database=f"{url.database}_test").render_as_string(hide_password=False)


def _with_worker_suffix(test_url: str) -> str:
    """Append the pytest-xdist worker id (``_gwN``) to the test database name.

    Applied to the module ``_test_url`` — and through it to
    ``WAREHOUSE2_TEST_DATABASE_URL`` — immediately after the URL is determined
    and before the development/test guard, so the migration tests, engines and
    dependency overrides in a worker process all target that worker's own
    database. Plain pytest (no ``PYTEST_XDIST_WORKER``) and the dummy URL
    (DB-free mode) are never suffixed; an already-suffixed URL is left alone
    so the transformation is idempotent.
    """
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    if not worker or _WORKER_ID.fullmatch(worker) is None:
        return test_url
    if test_url == _DUMMY_URL:
        return test_url
    url = make_url(test_url)
    if url.database is None or _WORKER_DATABASE_NAME.fullmatch(url.database):
        return test_url
    return url.set(database=f"{url.database}_{worker}").render_as_string(hide_password=False)


def _ensure_database_exists(url: str) -> None:
    """Create the database named by ``url`` if it is missing (idempotent).

    Connects to the maintenance database (``postgres``, falling back to
    ``template1``) with the same host/port/credentials on an AUTOCOMMIT
    connection — psycopg opens implicit transactions and ``CREATE DATABASE``
    cannot run inside one. Two xdist workers ask for two different names,
    never the same one. On insufficient privilege the failure carries the
    exact one-time SQL an administrator can run. The dummy URL names no real
    database and is left untouched.
    """
    if url == _DUMMY_URL:
        return
    target = make_url(url)
    database = target.database
    if database is None:
        return
    last_error: Exception | None = None
    for maintenance_database in ("postgres", "template1"):
        try:
            with (
                psycopg.connect(
                    dbname=maintenance_database,
                    host=target.host,
                    port=target.port,
                    user=target.username,
                    password=target.password,
                    autocommit=True,
                ) as connection,
                connection.cursor() as cursor,
            ):
                cursor.execute("SELECT 1 FROM pg_database WHERE datname = %s", (database,))
                if cursor.fetchone() is None:
                    cursor.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
            return
        except InsufficientPrivilege as exc:
            role = target.username or "the test role"
            raise RuntimeError(
                f"Cannot create the test database {database!r}: role {role!r} lacks "
                "CREATEDB. Ask an administrator to run once:\n"
                f"  ALTER ROLE {role} CREATEDB;\n"
                "or create the worker databases directly:\n"
                f"  CREATE DATABASE {database};"
            ) from exc
        except psycopg.OperationalError as exc:
            last_error = exc
    raise RuntimeError(
        f"Cannot reach a maintenance database to create {database!r}: {last_error}"
    ) from last_error


_explicit_test_url = os.environ.get("WAREHOUSE2_TEST_DATABASE_URL")
_development_url = os.environ.get("WAREHOUSE2_DATABASE_URL") or _dotenv_database_url()
# The controller may import this module before spawning workers and leave
# WAREHOUSE2_DATABASE_URL pointing at the dummy URL; a worker that inherits
# it must treat a development URL equal to the dummy as "no development URL"
# instead of tripping the equality guard below.
if _development_url == _DUMMY_URL:
    _development_url = None

if _explicit_test_url:
    _test_url = _explicit_test_url
elif _development_url:
    _test_url = _dedicated_test_url(_development_url)
else:
    _test_url = _DUMMY_URL

# Per-worker database, applied before the guard so both xdist spawn orders
# (controller imports conftest first, or workers collect from a clean
# environment) resolve to the same worker URL.
_test_url = _with_worker_suffix(_test_url)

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

from app.domains.reporting.querywriter import APPROVED_VIEWS  # noqa: E402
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

    _ensure_database_exists(_test_url)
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
    if not _is_test_database_name(test_database):
        raise RuntimeError(
            "The dedicated test database name must match '.+_test' (plain pytest) "
            "or '.+_test_gw<NN>' (pytest-xdist worker)."
        )
    _ensure_database_exists(test_url)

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


@pytest.fixture(scope="session")
def reporting_role_grants(platform_engine: Engine) -> str | None:
    """Re-grant the approved reporting views to the read-only role (QRY-04).

    ``platform_engine`` rebuilds the schema from migrations, and a recreated
    view has no grants, so the reporting role loses SELECT on the views it
    exists to read. Shared by the Query Writer and assistant suites; both
    skip their reporting-connection tests when no reporting DSN is
    configured at all.
    """
    dsn = get_settings().test_reporting_database_dsn
    if not dsn:
        return None
    username = make_url(dsn).username
    database = make_url(platform_engine.url).database
    if not username or not re.fullmatch(r"[a-z_][a-z0-9_]*", username):
        return None
    if not database or not re.fullmatch(r"[a-z_][a-z0-9_]*", database):
        return None
    views = ", ".join(APPROVED_VIEWS)
    with platform_engine.begin() as connection:
        connection.execute(text(f'GRANT CONNECT ON DATABASE "{database}" TO {username}'))
        connection.execute(text(f"GRANT USAGE ON SCHEMA public TO {username}"))
        connection.execute(text(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {username}"))
        connection.execute(text(f"GRANT SELECT ON {views} TO {username}"))
    return dsn
