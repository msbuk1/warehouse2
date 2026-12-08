"""Fixtures for database-backed platform tests."""

from __future__ import annotations

import uuid
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.domains.identity.context import ActorContext
from app.domains.identity.dependencies import require_authenticated
from app.domains.identity.policy import PERMISSION_CATALOGUE
from app.domains.platform.imports.batch_service import get_import_registry
from app.domains.platform.imports.definition import ImportDefinitionRegistry

PLATFORM_TABLES = (
    "attachment",
    "audit_event",
    "outbox_message",
    "idempotency_key",
    "import_batch",
    "job",
    "document_sequence",
)

PLATFORM_ACTOR = ActorContext(
    user_id=uuid.UUID(int=1),
    login="platform-test",
    display_name="Platform test",
    permissions=frozenset(item.code for item in PERMISSION_CATALOGUE),
)


def truncate_platform_tables(engine: Engine) -> None:
    """Remove all platform rows; views and schema stay in place.

    ``audit_event`` rejects ``TRUNCATE`` at the database boundary, so the reset
    disables the statement trigger for its own transaction and enables it again
    before returning.
    """

    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_truncate"))
        connection.execute(
            text(f"TRUNCATE TABLE {', '.join(PLATFORM_TABLES)} RESTART IDENTITY CASCADE")
        )
        connection.execute(text("ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_truncate"))


def ensure_platform_actor(engine: Engine) -> None:
    """Insert the synthetic platform actor so idempotency keys can reference it.

    ``idempotency_key.actor_id`` is a foreign key to ``app_user``. Platform
    tests use :data:`PLATFORM_ACTOR` instead of a seeded login, so the parent
    row must exist before a request reserves a key.
    """

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                INSERT INTO app_user (id, login, display_name, password_hash)
                VALUES (:id, :login, :display_name, 'not-used-by-platform-tests')
                ON CONFLICT (id) DO NOTHING
                """
            ),
            {
                "id": PLATFORM_ACTOR.user_id,
                "login": PLATFORM_ACTOR.login,
                "display_name": PLATFORM_ACTOR.display_name,
            },
        )


@pytest.fixture()
def clean_platform_tables(platform_engine: Engine) -> Iterator[None]:
    truncate_platform_tables(platform_engine)
    yield
    truncate_platform_tables(platform_engine)


@pytest.fixture()
def import_registry() -> ImportDefinitionRegistry:
    return ImportDefinitionRegistry()


@pytest.fixture()
def db_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_platform_tables(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        yield session
        session.rollback()
    truncate_platform_tables(platform_engine)


@pytest.fixture()
def session_factory(platform_engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=platform_engine, expire_on_commit=False)


@pytest.fixture()
def chain_session(platform_engine: Engine) -> Iterator[Session]:
    """A session over an isolated chain view built from test-only links."""

    truncate_platform_tables(platform_engine)
    with platform_engine.begin() as connection:
        connection.execute(text("DROP VIEW IF EXISTS platform_test_document_chain"))
        connection.execute(text("DROP TABLE IF EXISTS platform_test_chain_link"))
        connection.execute(
            text(
                """
                CREATE TABLE platform_test_chain_link (
                    upstream_document_type varchar(40) NOT NULL,
                    upstream_document_id varchar(64) NOT NULL,
                    upstream_line_id varchar(64) NOT NULL,
                    downstream_document_type varchar(40) NOT NULL,
                    downstream_document_id varchar(64) NOT NULL,
                    downstream_line_id varchar(64) NOT NULL,
                    relationship varchar(20) NOT NULL,
                    quantity numeric(18,4) NOT NULL,
                    created_at timestamptz NOT NULL DEFAULT now()
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE VIEW platform_test_document_chain AS
                SELECT * FROM platform_test_chain_link
                """
            )
        )
    try:
        with Session(platform_engine, expire_on_commit=False) as session:
            yield session
            session.rollback()
    finally:
        with platform_engine.begin() as connection:
            connection.execute(text("DROP VIEW IF EXISTS platform_test_document_chain"))
            connection.execute(text("DROP TABLE IF EXISTS platform_test_chain_link"))
        truncate_platform_tables(platform_engine)


@pytest.fixture()
def db_client(
    app: FastAPI,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> Iterator[TestClient]:
    """API client whose request sessions use the dedicated test database."""

    truncate_platform_tables(platform_engine)
    ensure_platform_actor(platform_engine)
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_import_registry] = lambda: import_registry
    app.dependency_overrides[require_authenticated] = lambda: PLATFORM_ACTOR
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        truncate_platform_tables(platform_engine)
