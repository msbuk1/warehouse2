"""Queue API tests: enqueue, duplicate guard, PDF at queue time, providers.

Covers design section 4 (and the section 8 queue tests): queueing never
opens a socket, the PDF is rendered and stored content-addressed at queue
time, the recipient is resolved and snapshotted (422 ``no_recipient_email``
when blank), an unsupported document type is rejected with 422, a duplicate
QUEUED row is a 409, enqueue is idempotent per Idempotency-Key, and the
statement and sales invoice providers behave as section 5 describes.
"""

from __future__ import annotations

import hashlib
import io
import re
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.documents.fields import format_value
from app.domains.emailing.models import EmailOutbox
from app.domains.finance.creditcontrol.models import Statement
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import Job
from app.tests.creditcontrol.test_reminders import _pdf_text
from app.tests.documents.test_sales_invoice_pdf import _bank_account, _patch_profile
from app.tests.emailing.conftest import (
    EMAIL_OUTBOX_URL,
    STATEMENT_PDF_BYTES,
    FakeSmtpTransport,
    configure_email_settings,
    make_email_customer,
    make_sales_invoice,
    make_statement,
    run_worker,
)
from app.tests.finance.test_banking import _make_gl_account
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers


def _outbox_count(session: Session) -> int:
    return int(session.execute(select(func.count()).select_from(EmailOutbox)).scalar_one())


def _enqueue(
    client: TestClient, document_type: str, document_id: uuid.UUID, **extra: object
) -> Any:
    payload: dict[str, object] = {
        "document_type": document_type,
        "document_id": str(document_id),
        **extra,
    }
    return client.post(EMAIL_OUTBOX_URL, json=payload, headers=idempotency_headers())


# ---------------------------------------------------------------------------
# Queueing never sends (and never opens a socket)
# ---------------------------------------------------------------------------


def test_enqueue_never_opens_a_connection(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
) -> None:
    configure_email_settings(emailing_session)
    customer = make_email_customer(admin_client)
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id)

    assert response.status_code == 201, response.text
    # Zero connects and zero sends during the request.
    assert fake_transport.send_calls == []
    assert fake_transport.test_calls == []
    body = response.json()
    assert body["status"] == "QUEUED"
    assert body["attempts"] == 0
    assert response.headers["Location"] == f"{EMAIL_OUTBOX_URL}/{body['id']}"


def test_enqueue_creates_a_queued_outbox_row_and_a_linked_dispatch_job(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client)
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id)
    assert response.status_code == 201, response.text
    body = response.json()

    assert body["document_type"] == "STATEMENT"
    assert body["document_id"] == str(statement.id)
    assert body["partner_id"] == customer["id"]
    assert body["to_address"] == "billing@customer.example"
    assert body["sent_at"] is None
    assert body["last_error"] is None
    next_attempt_at = datetime.fromisoformat(body["next_attempt_at"])
    assert next_attempt_at.tzinfo is not None
    assert (datetime.now(UTC) - next_attempt_at).total_seconds() < 30

    emailing_session.expire_all()
    job = emailing_session.get(Job, uuid.UUID(body["job_id"]))
    assert job is not None
    assert job.job_type == "email.dispatch"
    assert job.status == "QUEUED"
    assert job.requested_by == "admin"
    row = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert row is not None
    assert row.job_id == job.id
    assert row.created_by == "admin"
    assert row.updated_by == "admin"


# ---------------------------------------------------------------------------
# Recipient resolution
# ---------------------------------------------------------------------------


def test_enqueue_rejects_document_without_recipient(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-NOEMAIL", email=None)
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id)

    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert details["reason"] == "no_recipient_email"
    assert details["customer_id"] == customer["id"]
    assert _outbox_count(emailing_session) == 0

    # A blank explicit recipient is the same failure.
    blank = _enqueue(admin_client, "STATEMENT", statement.id, to="   ")
    assert blank.status_code == 422, blank.text
    assert blank.json()["error"]["details"]["reason"] == "no_recipient_email"
    assert _outbox_count(emailing_session) == 0


def test_enqueue_uses_to_override_when_the_customer_has_no_email(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-OVERRIDE", email=None)
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id, to="ap@customer.example")

    assert response.status_code == 201, response.text
    assert response.json()["to_address"] == "ap@customer.example"


def test_enqueue_rejects_invalid_to_address(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-BADTO")
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id, to="not-an-email")

    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["field"] == "to"
    assert _outbox_count(emailing_session) == 0


# ---------------------------------------------------------------------------
# Unsupported types, missing documents, duplicates and idempotency
# ---------------------------------------------------------------------------


def test_enqueue_rejects_unsupported_document_type(
    admin_client: TestClient, emailing_session: Session
) -> None:
    # A genuinely unknown type still stops at the provider seam with 422.
    unknown = _enqueue(admin_client, "PURCHASE_ORDER", uuid.uuid4())
    assert unknown.status_code == 422, unknown.text
    details = unknown.json()["error"]["details"]
    assert details["reason"] == "unsupported_document_type"
    assert details["document_type"] == "PURCHASE_ORDER"

    nonsense = _enqueue(admin_client, "NOT_A_DOCUMENT", uuid.uuid4())
    assert nonsense.status_code == 422, nonsense.text
    assert nonsense.json()["error"]["details"]["reason"] == "unsupported_document_type"

    # SALES_ACKNOWLEDGEMENT has a provider now, so it gets past that guard and
    # fails on the missing order instead (404); a real acknowledged order
    # enqueues in test_email_acknowledgement.py.
    acknowledgement = _enqueue(admin_client, "SALES_ACKNOWLEDGEMENT", uuid.uuid4())
    assert acknowledgement.status_code == 404, acknowledgement.text
    assert acknowledgement.json()["error"]["code"] == "not_found"

    assert _outbox_count(emailing_session) == 0


def test_enqueue_unknown_document_is_not_found(
    admin_client: TestClient, emailing_session: Session
) -> None:
    response = _enqueue(admin_client, "STATEMENT", uuid.uuid4())

    assert response.status_code == 404, response.text
    assert _outbox_count(emailing_session) == 0


def test_enqueue_is_idempotent(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-IDEMPOTENT")
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()
    headers = idempotency_headers()
    payload = {"document_type": "STATEMENT", "document_id": str(statement.id)}

    first = admin_client.post(EMAIL_OUTBOX_URL, json=payload, headers=headers)
    second = admin_client.post(EMAIL_OUTBOX_URL, json=payload, headers=headers)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.json() == first.json()
    assert first.headers["Location"] == second.headers["Location"]
    assert _outbox_count(emailing_session) == 1


def test_enqueue_rejects_duplicate_queued_document(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-DUPLICATE")
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    first = _enqueue(admin_client, "STATEMENT", statement.id)
    assert first.status_code == 201, first.text

    second = _enqueue(admin_client, "STATEMENT", statement.id)

    assert second.status_code == 409, second.text
    details = second.json()["error"]["details"]
    assert details["reason"] == "duplicate_queued_document"
    assert details["outbox_id"] == first.json()["id"]
    assert _outbox_count(emailing_session) == 1


# ---------------------------------------------------------------------------
# Statement provider
# ---------------------------------------------------------------------------


def test_enqueue_rejects_statement_that_is_not_rendered(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-PENDING")
    pending = make_statement(
        emailing_session,
        attachment_storage,
        customer_id=uuid.UUID(customer["id"]),
        status="PENDING",
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", pending.id)

    assert response.status_code == 409, response.text
    details = response.json()["error"]["details"]
    assert details["reason"] == "statement_not_rendered"
    assert details["statement_id"] == str(pending.id)
    assert _outbox_count(emailing_session) == 0


def test_enqueue_statement_renders_template_and_snapshots_the_recipient(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-TEMPLATE", name="Template Buyer Ltd")
    statement = make_statement(
        emailing_session,
        attachment_storage,
        customer_id=uuid.UUID(customer["id"]),
        closing_balance="1234.50",
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id)
    assert response.status_code == 201, response.text
    body = response.json()

    assert body["subject"] == f"Statement of account statement-{statement.id}"
    assert "Dear Template Buyer Ltd," in body["body"]
    assert f"your statement statement-{statement.id}" in body["body"]
    assert "\u00a31,234.50" in body["body"]
    assert "as at 2026-11-30" in body["body"]
    assert body["attachment_filename"] == f"statement-{statement.id}.pdf"
    assert body["attachment_sha256"] == hashlib.sha256(STATEMENT_PDF_BYTES).hexdigest()
    assert body["attachment_byte_size"] == len(STATEMENT_PDF_BYTES)


def test_pdf_is_rendered_at_queue_time_not_send_time(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    customer = make_email_customer(admin_client, code="CUS-QUEUEPDF")
    statement = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    emailing_session.commit()

    response = _enqueue(admin_client, "STATEMENT", statement.id)
    assert response.status_code == 201, response.text
    body = response.json()
    queued_sha = body["attachment_sha256"]
    assert queued_sha == hashlib.sha256(STATEMENT_PDF_BYTES).hexdigest()
    assert body["attachment_byte_size"] == len(STATEMENT_PDF_BYTES)
    # The bytes exist content-addressed before any worker runs.
    assert attachment_storage.exists(queued_sha)
    assert attachment_storage.read(queued_sha) == STATEMENT_PDF_BYTES

    # Editing (re-rendering) the document after queueing cannot change what
    # was queued: the statement row now points at different bytes.
    rerendered = b"%PDF-1.4\n% re-rendered statement bytes\n%%EOF\n"
    stored = attachment_storage.store_stream(io.BytesIO(rerendered), max_bytes=20 * 1024 * 1024)
    assert stored.sha256 != queued_sha
    emailing_session.expire_all()
    row = emailing_session.get(Statement, statement.id)
    assert row is not None
    row.sha256 = stored.sha256
    row.byte_size = stored.byte_size
    emailing_session.commit()

    run_worker(app, platform_engine)

    assert len(fake_transport.send_calls) == 1
    message = fake_transport.send_calls[0].message
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_payload(decode=True) == STATEMENT_PDF_BYTES
    emailing_session.expire_all()
    outbox = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert outbox is not None
    assert outbox.status == "SENT"
    assert outbox.attachment_sha256 == queued_sha


# ---------------------------------------------------------------------------
# Sales invoice provider
# ---------------------------------------------------------------------------


def test_sales_invoice_provider_renders_the_designer_pdf_at_queue_time(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    fake_transport: FakeSmtpTransport,
    app: FastAPI,
    platform_engine: Engine,
) -> None:
    configure_email_settings(emailing_session)
    invoice = make_sales_invoice(admin_client, emailing_session)
    expected_amount = format_value("money", "gbp_2dp", invoice.grand_total)

    response = _enqueue(admin_client, "SALES_INVOICE", invoice.id)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["document_type"] == "SALES_INVOICE"
    assert body["document_id"] == str(invoice.id)
    assert body["partner_id"] == str(invoice.customer_id)
    assert body["to_address"] == "billing@example.com"
    assert body["subject"] == f"Invoice {invoice.document_number}"
    assert f"invoice {invoice.document_number}" in body["body"]
    assert expected_amount in body["body"]
    assert f"due on {invoice.due_date.isoformat()}" in body["body"]
    assert body["attachment_filename"] == f"{invoice.document_number}.pdf"
    assert re.fullmatch(r"[0-9a-f]{64}", body["attachment_sha256"])
    pdf_bytes = attachment_storage.read(body["attachment_sha256"])
    assert len(pdf_bytes) == body["attachment_byte_size"]
    assert pdf_bytes.startswith(b"%PDF")
    assert hashlib.sha256(pdf_bytes).hexdigest() == body["attachment_sha256"]

    # Editing the invoice after queueing cannot change the queued bytes: the
    # worker attaches the frozen blob and never re-renders.
    emailing_session.expire_all()
    stored_invoice = emailing_session.get(type(invoice), invoice.id)
    assert stored_invoice is not None
    stored_invoice.grand_total = Decimal("9999.0000")
    emailing_session.commit()

    run_worker(app, platform_engine)

    assert len(fake_transport.send_calls) == 1
    message = fake_transport.send_calls[0].message
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_payload(decode=True) == pdf_bytes
    emailing_session.expire_all()
    outbox = emailing_session.get(EmailOutbox, uuid.UUID(body["id"]))
    assert outbox is not None
    assert outbox.status == "SENT"
    assert outbox.attachment_sha256 == body["attachment_sha256"]


def test_DOC_40_an_emailed_invoice_prints_only_the_chosen_bank_account(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
    app: FastAPI,
) -> None:
    configure_email_settings(emailing_session)
    invoice = make_sales_invoice(admin_client, emailing_session)
    chosen = _bank_account(emailing_session, app, "Invoice Bank", "1100", "12345678")
    _make_gl_account(emailing_session, "1015", "Second bank")
    _bank_account(emailing_session, app, "Payroll Bank", "1015", "87654321")
    chosen_response = _patch_profile(
        admin_client, company_name="Example Trading Ltd", invoice_bank_account_id=str(chosen.id)
    )
    assert chosen_response.status_code == 200, chosen_response.text

    # A closed account stops the email before anything is queued.
    chosen.is_active = False
    emailing_session.commit()
    refused = _enqueue(admin_client, "SALES_INVOICE", invoice.id)
    assert refused.status_code == 409, refused.text
    assert "bank_account_inactive" in refused.text
    assert _outbox_count(emailing_session) == 0

    chosen.is_active = True
    emailing_session.commit()
    queued = _enqueue(admin_client, "SALES_INVOICE", invoice.id)
    assert queued.status_code == 201, queued.text
    text = _pdf_text(attachment_storage.read(queued.json()["attachment_sha256"]))
    assert "12345678" in text
    assert "87654321" not in text


# ---------------------------------------------------------------------------
# Listing, detail and permission denials
# ---------------------------------------------------------------------------


def test_email_outbox_list_filters_and_detail(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-LIST")
    first = make_statement(
        emailing_session, attachment_storage, customer_id=uuid.UUID(customer["id"])
    )
    second = make_statement(
        emailing_session,
        attachment_storage,
        customer_id=uuid.UUID(customer["id"]),
        version=2,
    )
    emailing_session.commit()
    id_a = _enqueue(admin_client, "STATEMENT", first.id).json()["id"]
    id_b = _enqueue(admin_client, "STATEMENT", second.id).json()["id"]

    listed = admin_client.get(EMAIL_OUTBOX_URL)
    assert listed.status_code == 200, listed.text
    page = listed.json()
    assert page["pagination"]["total"] == 2
    assert page["pagination"]["page"] == 1
    assert {row["id"] for row in page["data"]} == {id_a, id_b}

    filtered_status = admin_client.get(EMAIL_OUTBOX_URL, params={"status": "SENT"})
    assert filtered_status.status_code == 200, filtered_status.text
    assert filtered_status.json()["pagination"]["total"] == 0

    queued = admin_client.get(EMAIL_OUTBOX_URL, params={"status": "QUEUED"})
    assert queued.json()["pagination"]["total"] == 2

    wrong_type = admin_client.get(EMAIL_OUTBOX_URL, params={"document_type": "SALES_INVOICE"})
    assert wrong_type.json()["pagination"]["total"] == 0
    right_type = admin_client.get(EMAIL_OUTBOX_URL, params={"document_type": "STATEMENT"})
    assert right_type.json()["pagination"]["total"] == 2

    detail = admin_client.get(f"{EMAIL_OUTBOX_URL}/{id_a}")
    assert detail.status_code == 200, detail.text
    detail_body = detail.json()
    assert detail_body["id"] == id_a
    assert detail_body["status"] == "QUEUED"
    # Never the attachment bytes.
    assert "attachment" not in {key for key in detail_body if key.endswith("_bytes")}
    assert set(detail_body) == {
        "id",
        "document_type",
        "document_id",
        "partner_id",
        "to_address",
        "subject",
        "body",
        "attachment_sha256",
        "attachment_filename",
        "attachment_byte_size",
        "status",
        "attempts",
        "next_attempt_at",
        "last_error",
        "sent_at",
        "job_id",
        "created_by",
        "updated_by",
        "created_at",
        "updated_at",
    }

    missing = admin_client.get(f"{EMAIL_OUTBOX_URL}/{uuid.uuid4()}")
    assert missing.status_code == 404


def test_email_outbox_enqueue_denied_without_scope(
    emailing_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(
        emailing_session,
        code="EMAIL_VIEWER",
        permission_codes=["dashboard:view", "documents:emailing:view"],
    )
    create_user(
        emailing_session,
        login="email-viewer",
        password="email-viewer-password-123",
        role_codes=["EMAIL_VIEWER"],
    )
    sign_in(emailing_client, platform_engine, "email-viewer", "email-viewer-password-123")

    response = emailing_client.post(
        EMAIL_OUTBOX_URL,
        json={"document_type": "STATEMENT", "document_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "forbidden"
    assert response.json()["error"]["details"]["required_scope"] == "documents:emailing:send"


def test_email_outbox_list_denied_without_scope(
    emailing_client: TestClient,
    emailing_session: Session,
    platform_engine: Engine,
) -> None:
    create_role(emailing_session, code="NO_OUTBOX", permission_codes=["dashboard:view"])
    create_user(
        emailing_session,
        login="no-outbox",
        password="no-outbox-password-123",
        role_codes=["NO_OUTBOX"],
    )
    sign_in(emailing_client, platform_engine, "no-outbox", "no-outbox-password-123")

    response = emailing_client.get(EMAIL_OUTBOX_URL)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "forbidden"
    assert response.json()["error"]["details"]["required_scope"] == "documents:emailing:view"
