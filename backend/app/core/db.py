"""Lazy SQLAlchemy engine and session management."""

from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None


def get_engine(settings: Settings | None = None) -> Engine:
    """Return the process-wide engine, creating it on first use."""

    global _engine
    if _engine is None:
        resolved = settings or get_settings()
        _engine = create_engine(
            resolved.database_dsn,
            echo=resolved.sql_echo,
            pool_pre_ping=True,
        )
    return _engine


def get_session_factory(settings: Settings | None = None) -> sessionmaker[Session]:
    """Return the process-wide session factory, creating it on first use."""

    global _session_factory
    if _session_factory is None:
        _session_factory = sessionmaker(
            bind=get_engine(settings),
            autoflush=False,
            expire_on_commit=False,
        )
    return _session_factory


def get_db() -> Iterator[Session]:
    """Yield a session for request-scoped use.

    No commit or rollback policy is applied here; callers own the transaction.
    """

    with get_session_factory()() as session:
        yield session


def check_database(session: Session) -> None:
    """Raise if the database cannot answer a trivial query."""

    session.execute(text("SELECT 1"))


def dispose_engine() -> None:
    """Dispose the pool and forget the cached engine and session factory."""

    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None
