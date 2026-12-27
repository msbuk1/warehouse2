"""Template substitution and queue-time snapshotting tests (design section 3).

``render_template`` replaces the fixed merge-field set and leaves unknown
``{{fields}}`` verbatim; the rendered subject/body are snapshotted on the
outbox row at queue time so a later template edit cannot rewrite queued mail.
"""

from __future__ import annotations

import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.emailing.models import EmailOutbox
from app.domains.emailing.templates import EMAIL_MERGE_FIELDS, render_template
from app.domains.finance.creditcontrol.models import MessageTemplate
from app.domains.partners.models import Customer
from app.domains.platform.attachments.storage import AttachmentStorage
from app.tests.emailing.conftest import (
    EMAIL_OUTBOX_URL,
    make_email_customer,
    make_statement,
)
from app.tests.masterdata_helpers import idempotency_headers

MERGE_VALUES = {
    "document_number": "INV-0001",
    "partner_name": "Acme Ltd",
    "amount_due": "\u00a3123.45",
    "due_date": "2026-12-31",
}


def test_email_template_substitution_known_fields() -> None:
    assert set(MERGE_VALUES) == set(EMAIL_MERGE_FIELDS)
    template = (
        "Dear {{partner_name}}, invoice {{document_number}} for {{amount_due}} "
        "is due on {{due_date}}."
    )

    rendered = render_template(template, MERGE_VALUES)

    assert rendered == "Dear Acme Ltd, invoice INV-0001 for \u00a3123.45 is due on 2026-12-31."


def test_email_template_substitution_leaves_unknown_placeholders_verbatim() -> None:
    template = "Dear {{partner_name}}, {{typo}} and {{document_number}} ({{another_typo}})."

    rendered = render_template(template, MERGE_VALUES)

    assert rendered == "Dear Acme Ltd, {{typo}} and INV-0001 ({{another_typo}})."


def test_email_template_substitution_keeps_text_without_placeholders() -> None:
    assert render_template("No placeholders here.", MERGE_VALUES) == "No placeholders here."
    assert render_template("{{unknown_only}}", MERGE_VALUES) == "{{unknown_only}}"


def test_queued_subject_and_body_are_snapshotted(
    admin_client: TestClient,
    emailing_session: Session,
    attachment_storage: AttachmentStorage,
) -> None:
    customer = make_email_customer(admin_client, code="CUS-SNAP", name="Snapshot Customer Ltd")
    statement = make_statement(
        emailing_session,
        attachment_storage,
        customer_id=uuid.UUID(customer["id"]),
        closing_balance="1234.50",
    )
    emailing_session.commit()

    response = admin_client.post(
        EMAIL_OUTBOX_URL,
        json={"document_type": "STATEMENT", "document_id": str(statement.id)},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    outbox_id = response.json()["id"]
    expected_subject = f"Statement of account statement-{statement.id}"
    assert response.json()["subject"] == expected_subject
    assert "Snapshot Customer Ltd" in response.json()["body"]
    assert "\u00a31,234.50" in response.json()["body"]
    assert f"statement-{statement.id}" in response.json()["body"]
    assert "2026-11-30" in response.json()["body"]

    # A later template edit and a later customer rename cannot rewrite what
    # was queued.
    emailing_session.expire_all()
    template = emailing_session.execute(
        select(MessageTemplate).where(MessageTemplate.code == "email.statement")
    ).scalar_one()
    template.subject = "CHANGED {{document_number}}"
    template.body = "CHANGED BODY"
    customer_row = emailing_session.get(Customer, uuid.UUID(customer["id"]))
    assert customer_row is not None
    customer_row.name = "Renamed Customer"
    emailing_session.commit()

    row = emailing_session.get(EmailOutbox, uuid.UUID(outbox_id))
    assert row is not None
    assert row.subject == expected_subject
    assert "Snapshot Customer Ltd" in row.body
    assert "CHANGED" not in row.subject
    assert "CHANGED" not in row.body

    fetched = admin_client.get(f"{EMAIL_OUTBOX_URL}/{outbox_id}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["subject"] == expected_subject
    assert "Snapshot Customer Ltd" in fetched.json()["body"]
