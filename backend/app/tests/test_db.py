"""Database engine and session factory tests.

These tests never open a connection: engine and session creation are lazy.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import cast
from unittest.mock import MagicMock

import pytest
from pydantic import SecretStr
from sqlalchemy import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.core.db import (
    check_database,
    dispose_engine,
    get_db,
    get_engine,
    get_session_factory,
)

_DUMMY_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"


@pytest.fixture()
def settings() -> Iterator[Settings]:
    dispose_engine()
    yield Settings(database_url=SecretStr(_DUMMY_URL))
    dispose_engine()


def test_get_engine_returns_sqlalchemy_engine(settings: Settings) -> None:
    engine = get_engine(settings)

    assert isinstance(engine, Engine)
    assert engine.url.drivername == "postgresql+psycopg"


def test_get_engine_caches_the_engine(settings: Settings) -> None:
    assert get_engine(settings) is get_engine(settings)


def test_get_session_factory_returns_sessionmaker(settings: Settings) -> None:
    factory = get_session_factory(settings)

    assert isinstance(factory, sessionmaker)


def test_dispose_engine_resets_cached_globals(settings: Settings) -> None:
    first_engine = get_engine(settings)
    first_factory = get_session_factory(settings)

    dispose_engine()

    second_engine = get_engine(settings)
    second_factory = get_session_factory(settings)
    assert second_engine is not first_engine
    assert second_factory is not first_factory
    assert second_factory.kw["bind"] is second_engine


def test_check_database_executes_once() -> None:
    session = MagicMock()

    check_database(cast(Session, session))

    session.execute.assert_called_once()


def test_get_db_yields_a_session() -> None:
    dispose_engine()
    try:
        sessions = list(get_db())
    finally:
        dispose_engine()

    assert len(sessions) == 1
    assert isinstance(sessions[0], Session)
