"""Audit append-only records and the transactional outbox."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import Engine, func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from app.domains.platform.audit import AuditError, AuditService
from app.domains.platform.models import AuditEvent, Job, OutboxMessage
from app.domains.platform.outbox import OutboxDispatcher, OutboxService


def test_X_19_state_change_is_audited(db_session: Session) -> None:
    event = AuditService(db_session).record_state_change(
        actor="alice",
        entity_type="SALES_ORDER",
        entity_id="42",
        from_status=20,
        to_status=30,
        source_document_type="SALES_ORDER",
        source_document_id="42",
        reason="Customer confirmation sent.",
    )
    db_session.commit()

    stored = db_session.get(AuditEvent, event.id)
    assert stored is not None
    assert stored.actor == "alice"
    assert stored.action == "document.status_changed"
    assert stored.before_values == {"status": 20}
    assert stored.after_values == {"status": 30}
    assert stored.reason == "Customer confirmation sent."

    stored.action = "tampered"
    with pytest.raises(AuditError):
        db_session.flush()
    db_session.rollback()


def test_X_22_outbox_written_in_same_transaction(db_session: Session) -> None:
    outbox = OutboxService(db_session)
    db_session.add(Job(job_type="domain_change"))
    outbox.add(
        event_type="sales_order.confirmed",
        aggregate_type="SALES_ORDER",
        aggregate_id="42",
        payload={"order_id": "42"},
    )
    db_session.commit()

    assert _count(db_session, Job) == 1
    assert _count(db_session, OutboxMessage) == 1

    db_session.add(Job(job_type="rolled_back"))
    outbox.add(
        event_type="sales_order.confirmed",
        aggregate_type="SALES_ORDER",
        aggregate_id="43",
        payload={"order_id": "43"},
    )
    db_session.rollback()

    assert _count(db_session, Job) == 1
    assert _count(db_session, OutboxMessage) == 1
    stored = db_session.execute(select(OutboxMessage)).scalar_one()
    assert stored.payload == {"order_id": "42"}
    assert stored.status == "PENDING"


def _count(session: Session, model: type[Job] | type[OutboxMessage]) -> int:
    return session.execute(select(func.count()).select_from(model)).scalar_one()


def test_X_19_audit_is_append_only_in_the_database(
    platform_engine: Engine,
    clean_platform_tables: None,
) -> None:
    with Session(platform_engine) as session:
        event = AuditService(session).record(
            actor="alice",
            action="document.confirmed",
            entity_type="SALES_ORDER",
            entity_id="42",
        )
        session.commit()
        event_id = event.id

    with platform_engine.connect() as connection:
        with pytest.raises(DBAPIError):
            connection.execute(
                text("UPDATE audit_event SET actor = 'mallory' WHERE id = :id"),
                {"id": event_id},
            )
        connection.rollback()
        with pytest.raises(DBAPIError):
            connection.execute(
                text("DELETE FROM audit_event WHERE id = :id"),
                {"id": event_id},
            )
        connection.rollback()

    with Session(platform_engine) as session:
        stored = session.get(AuditEvent, event_id)
        assert stored is not None
        assert stored.actor == "alice"


def test_X_19_audit_append_only_rejects_truncate(
    platform_engine: Engine,
    clean_platform_tables: None,
) -> None:
    with Session(platform_engine) as session:
        event = AuditService(session).record(
            actor="alice",
            action="document.confirmed",
            entity_type="SALES_ORDER",
            entity_id="42",
        )
        session.commit()
        event_id = event.id

    with platform_engine.connect() as connection:
        with pytest.raises(DBAPIError):
            connection.execute(text("TRUNCATE TABLE audit_event"))
        connection.rollback()

    with Session(platform_engine) as session:
        assert session.get(AuditEvent, event_id) is not None


def _outbox_row(session: Session) -> OutboxMessage:
    return session.execute(select(OutboxMessage)).scalar_one()


def test_outbox_dispatcher_publishes_each_pending_row_once(
    session_factory: sessionmaker[Session],
    clean_platform_tables: None,
) -> None:
    with session_factory() as session:
        OutboxService(session).add(
            event_type="sales_order.confirmed",
            aggregate_type="SALES_ORDER",
            aggregate_id="42",
            payload={"order_id": "42"},
        )
        session.commit()

    published: list[OutboxMessage] = []
    dispatcher = OutboxDispatcher(session_factory, published.append, batch_size=10)

    assert dispatcher.dispatch_once() == 1
    assert dispatcher.dispatch_once() == 0
    assert len(published) == 1

    with session_factory() as session:
        row = _outbox_row(session)
        assert row.status == "PUBLISHED"
        assert row.published_at is not None
        assert row.attempts == 0


def test_outbox_dispatcher_retries_then_marks_failed(
    session_factory: sessionmaker[Session],
    clean_platform_tables: None,
) -> None:
    with session_factory() as session:
        OutboxService(session).add(
            event_type="sales_order.confirmed",
            aggregate_type="SALES_ORDER",
            aggregate_id="43",
        )
        session.commit()

    def always_fails(_message: OutboxMessage) -> None:
        raise RuntimeError("broker unavailable")

    dispatcher = OutboxDispatcher(
        session_factory,
        always_fails,
        batch_size=10,
        max_attempts=2,
    )

    assert dispatcher.dispatch_once() == 1
    with session_factory() as session:
        row = _outbox_row(session)
        assert row.status == "PENDING"
        assert row.attempts == 1
        assert row.last_error == "broker unavailable"

    # The retry is not due yet.
    assert dispatcher.dispatch_once() == 0

    with session_factory() as session:
        row = _outbox_row(session)
        row.available_at = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()

    assert dispatcher.dispatch_once() == 1
    with session_factory() as session:
        row = _outbox_row(session)
        assert row.status == "FAILED"
        assert row.attempts == 2
        assert row.last_error == "broker unavailable"
