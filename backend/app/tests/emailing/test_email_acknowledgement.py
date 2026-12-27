"""Sales order acknowledgement emailing — the third attachment provider.

Closes the PR #27 follow-up: ``SALES_ACKNOWLEDGEMENT`` was already in the
outbox check constraint with a seeded ``email.sales_acknowledgement``
template, but no provider was registered, so enqueue stopped at the seam
with 422 ``unsupported_document_type``. Now that the acknowledgement PDF
assembler has merged, ``AcknowledgementPdfProvider`` reuses that path — the
same data assembly, acknowledged-only rule and
``sales_order_acknowledgement`` template the PDF route uses — and renders
the PDF at queue time exactly like the invoice and statement providers.

Descriptive test names: this slice has no rule IDs (design ruling 4).
"""

from __future__ import annotations

import hashlib
import re
import uuid
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.documents.fields import format_value
from app.domains.emailing.models import EmailOutbox
from app.domains.partners.models import Customer
from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent, Job
from app.domains.sales.orders.models import SalesOrder
from app.tests.emailing.conftest import (
    EMAIL_OUTBOX_URL,
    FakeSmtpTransport,
    configure_email_settings,
    make_acknowledgement_order,
    run_worker,
)
from app.tests.masterdata_helpers import idempotency_headers


def _enqueue(
    client: TestClient, document_type: str, document_id: uuid.UUID, **extra: object
) -> Any:
    payload: dict[str, object] = {
        "document_type": document_type,
        "document_id": str(document_id),
        **extra,
    }
    return client.post(EMAIL_OUTBOX_URL, json=payload, headers=idempotency_headers())


def _outbox_count(session: Session) -> int:
    return int(session.execute(select(func.count()).select_from(EmailOutbox)).scalar_one())


def _audit_count(session: Session) -> int:
    return int(
        session.execute(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.action == "email.queued")
        ).scalar_one()
    )


# ---------------------------------------------------------------------------
# Enqueue: row, rendered message and the linked dispatch job
# ---------------------------------------------------------------------------


def test_enqueue_acknowledgement_queues_the_document_email(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    order = make_acknowledgement_order(admin_client, emailing_session)
    assert order.customer_id is not None
    assert order.required_date is not None
    customer = emailing_session.get(Customer, order.customer_id)
    assert customer is not None

    response = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", order.id)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["document_type"] == "SALES_ACKNOWLEDGEMENT"
    assert body["document_id"] == str(order.id)
    assert body["partner_id"] == str(order.customer_id)
    assert body["status"] == "QUEUED"
    assert body["attempts"] == 0
    assert body["created_by"] == "admin"

    # Merge fields resolved from the order (design §3): subject, partner name,
    # order total and required date.
    assert body["subject"] == f"Order acknowledgement {order.document_number}"
    assert f"Dear {customer.name}," in body["body"]
    assert f"our acknowledgement of order {order.document_number}" in body["body"]
    assert format_value("money", "gbp_2dp", order.grand_total) in body["body"]
    assert f"required by {order.required_date.isoformat()}" in body["body"]

    emailing_session.expire_all()
    job = emailing_session.get(Job, uuid.UUID(body["job_id"]))
    assert job is not None
    assert job.job_type == "email.dispatch"
    assert job.status == "QUEUED"
    assert job.requested_by == "admin"
    row = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert row is not None
    assert row.job_id == job.id
    assert row.document_type == "SALES_ACKNOWLEDGEMENT"


# ---------------------------------------------------------------------------
# The PDF is rendered and stored content-addressed at queue time
# ---------------------------------------------------------------------------


def test_enqueue_acknowledgement_renders_the_pdf_at_queue_time_and_delivers_it(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    emailing_session.commit()
    order = make_acknowledgement_order(admin_client, emailing_session)

    response = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", order.id)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["attachment_filename"] == f"{order.document_number}.pdf"
    assert re.fullmatch(r"[0-9a-f]{64}", body["attachment_sha256"])
    # Nothing was sent during the request: the bytes exist before the worker.
    assert fake_transport.send_calls == []
    pdf_bytes = attachment_storage.read(body["attachment_sha256"])
    assert pdf_bytes.startswith(b"%PDF")
    assert len(pdf_bytes) == body["attachment_byte_size"]
    assert hashlib.sha256(pdf_bytes).hexdigest() == body["attachment_sha256"]

    # Editing the order after queueing cannot change the queued bytes.
    emailing_session.expire_all()
    stored_order = emailing_session.get(SalesOrder, order.id)
    assert stored_order is not None
    stored_order.required_date = None
    emailing_session.commit()

    run_worker(app, platform_engine)

    assert len(fake_transport.send_calls) == 1
    message = fake_transport.send_calls[0].message
    assert message["To"] == "orders@customer.example"
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_payload(decode=True) == pdf_bytes
    emailing_session.expire_all()
    outbox = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert outbox is not None
    assert outbox.status == "SENT"
    assert outbox.attachment_sha256 == body["attachment_sha256"]


# ---------------------------------------------------------------------------
# Recipient
# ---------------------------------------------------------------------------


def test_enqueue_acknowledgement_snapshots_the_customer_email(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    order = make_acknowledgement_order(
        admin_client, emailing_session, email="orders@customer.example"
    )
    assert order.customer_id is not None
    customer = emailing_session.get(Customer, order.customer_id)
    assert customer is not None
    assert customer.email == "orders@customer.example"

    response = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", order.id)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["to_address"] == "orders@customer.example"
    assert body["to_address"] == customer.email
    # The explicit ``to`` override and the no-recipient refusal are the shared
    # service path (covered against STATEMENT in test_email_outbox.py).


# ---------------------------------------------------------------------------
# Audit
# ---------------------------------------------------------------------------


def test_enqueue_acknowledgement_is_audited(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    order = make_acknowledgement_order(admin_client, emailing_session)
    response = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", order.id)
    assert response.status_code == 201, response.text
    body = response.json()

    emailing_session.expire_all()
    queued = emailing_session.execute(
        select(AuditEvent).where(
            AuditEvent.action == "email.queued",
            AuditEvent.entity_id == body["id"],
        )
    ).scalar_one()
    assert queued.actor == "admin"
    assert queued.entity_type == "email_outbox"
    assert queued.after_values is not None
    assert queued.after_values["document_type"] == "SALES_ACKNOWLEDGEMENT"
    assert queued.after_values["document_id"] == body["document_id"]
    assert queued.after_values["partner_id"] == body["partner_id"]
    assert queued.after_values["to_address"] == "orders@customer.example"
    assert queued.after_values["template_code"] == "email.sales_acknowledgement"
    assert queued.after_values["attachment_sha256"] == body["attachment_sha256"]
    assert queued.after_values["attachment_filename"] == body["attachment_filename"]
    assert queued.after_values["attachment_byte_size"] == body["attachment_byte_size"]


# ---------------------------------------------------------------------------
# The acknowledged-only rule (the PDF route's rule, DOC-27)
# ---------------------------------------------------------------------------


def test_enqueue_refuses_an_order_that_was_never_acknowledged(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    order = make_acknowledgement_order(admin_client, emailing_session, acknowledge=False)

    response = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", order.id)

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "conflict"
    assert error["details"]["reason"] == "not_acknowledged"
    assert error["details"]["field"] == "status"

    # Refused at enqueue: no outbox row, no stored blob, no audit event — a
    # broken send is never queued.
    assert _outbox_count(emailing_session) == 0
    assert _audit_count(emailing_session) == 0
    attachments = emailing_session.execute(
        select(func.count()).select_from(Attachment)
    ).scalar_one()
    assert attachments == 0

    # The same order is refused by the acknowledgement PDF route, so the email
    # attachment and the downloadable PDF share one rule.
    refused = admin_client.post(
        f"/api/v1/documents/sales-orders/{order.id}/acknowledgement.pdf", json={}
    )
    assert refused.status_code == 409, refused.text
    assert "not_acknowledged" in refused.text
