"""Audit append-only records and the transactional outbox."""

from __future__ import annotations

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domains.platform.audit import AuditError, AuditService
from app.domains.platform.models import AuditEvent, Job, OutboxMessage
from app.domains.platform.outbox import OutboxService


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
