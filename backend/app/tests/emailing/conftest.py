"""Fixtures for the SMTP document emailing tests.

Mirrors the credit-control fixtures: truncate everything, then seed identity,
the ledger defaults and the three ``email.*`` message templates the migration
20261226_0056 seeds (the truncate wipes ``message_template``; this is the
test-fixture mirror of that migration seed). The document designer profile
and default templates are ensured too because the documents suite truncates
those tables at teardown, so a full-suite order can reach this suite without
them.

SMTP is always stubbed: ``fake_transport`` replaces ``smtp.get_transport``
with an in-memory transport, so no test opens a socket.
"""

from __future__ import annotations

import io
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app import worker as worker_module
from app.core.config import get_settings
from app.core.db import get_db
from app.core.field_crypto import FieldCipher
from app.domains.documents.fields import SEED_TEMPLATES
from app.domains.documents.models import CompanyDocumentProfile, DocumentTemplate
from app.domains.emailing import smtp
from app.domains.emailing.models import CompanyEmailSetting
from app.domains.emailing.services import EmailSettingsService
from app.domains.finance.creditcontrol.models import MessageTemplate, Statement, StatementRun
from app.domains.finance.ledger.service import seed_ledger_defaults
from app.domains.identity.seed import seed_identity
from app.domains.partners.models import Customer
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import SalesOrder
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import create_customer, truncate_master_data
from app.tests.sales.test_sales_invoices import (
    inv_line,
    issue_invoice_ok,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_orders import command, standard_so, world

EMAIL_SETTINGS_URL = "/api/v1/email-settings"
EMAIL_OUTBOX_URL = "/api/v1/email-outbox"

# Mirror of the migration 20261226_0056 message_template seed (code, subject,
# body): the truncate wipes message_template on every test.
EMAIL_TEMPLATES: tuple[tuple[str, str, str], ...] = (
    (
        "email.sales_invoice",
        "Invoice {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached invoice {{document_number}} for {{amount_due}}, "
            "due on {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
    (
        "email.statement",
        "Statement of account {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached your statement {{document_number}} with a closing "
            "balance of {{amount_due}} as at {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
    (
        "email.sales_acknowledgement",
        "Order acknowledgement {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached our acknowledgement of order {{document_number}} "
            "for {{amount_due}}, required by {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
)

STATEMENT_PDF_BYTES = b"%PDF-1.4\n% statement fixture bytes\n%%EOF\n"

SENT_PASSWORD = "smtp-secret-password"


# ---------------------------------------------------------------------------
# Seed helpers
# ---------------------------------------------------------------------------


def seed_emailing_defaults(session: Session) -> None:
    """Mirror the migration-0056 email message-template seed after a truncate."""

    for code, subject, body in EMAIL_TEMPLATES:
        existing = session.execute(
            select(MessageTemplate).where(MessageTemplate.code == code)
        ).scalar_one_or_none()
        if existing is not None:
            continue
        session.add(
            MessageTemplate(
                code=code,
                subject=subject,
                body=body,
                is_active=True,
                version=1,
                created_by="system",
                updated_by="system",
            )
        )
    session.flush()


def ensure_document_defaults(session: Session) -> None:
    """Ensure the seeded company profile and default document templates exist."""

    if session.get(CompanyDocumentProfile, 1) is None:
        session.add(CompanyDocumentProfile(id=1))
        session.flush()
    for seed in SEED_TEMPLATES:
        if session.get(DocumentTemplate, seed.id) is not None:
            continue
        session.add(
            DocumentTemplate(
                id=seed.id,
                document_type=seed.document_type,
                name=seed.name,
                is_default=True,
                is_active=True,
                page_width_mm=seed.page_width_mm,
                page_height_mm=seed.page_height_mm,
                margin_mm=seed.margin_mm,
                layout=seed.layout,
                created_by="system",
                updated_by="system",
            )
        )
    session.flush()


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture()
def emailing_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_emailing_defaults(session)
        ensure_document_defaults(session)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def emailing_client(
    app: FastAPI,
    emailing_session: Session,
    platform_engine: Engine,
    tmp_path: Path,
) -> Iterator[TestClient]:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def admin_client(emailing_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(emailing_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return emailing_client


@pytest.fixture()
def attachment_storage(emailing_client: TestClient, app: FastAPI) -> AttachmentStorage:
    """Attachment storage rooted at the per-test tmp directory."""

    return AttachmentStorage(app.state.settings.attachment_root)


@dataclass
class SentMail:
    """One message a fake transport was asked to send."""

    config: smtp.SmtpConfig
    message: EmailMessage


class FakeSmtpTransport:
    """In-memory ``SmtpTransport``: records every attempt, never opens a socket."""

    def __init__(self) -> None:
        self.test_calls: list[smtp.SmtpConfig] = []
        self.test_errors: list[Exception] = []
        self.send_calls: list[SentMail] = []
        self.send_errors: list[Exception] = []

    def test_connection(self, config: smtp.SmtpConfig) -> None:
        self.test_calls.append(config)
        if self.test_errors:
            raise self.test_errors.pop(0)

    def send(self, config: smtp.SmtpConfig, message: EmailMessage) -> None:
        self.send_calls.append(SentMail(config=config, message=message))
        if self.send_errors:
            raise self.send_errors.pop(0)


@pytest.fixture()
def fake_transport(monkeypatch: pytest.MonkeyPatch) -> FakeSmtpTransport:
    """Replace the real transport factory with a recording fake."""

    fake = FakeSmtpTransport()
    monkeypatch.setattr(smtp, "get_transport", lambda: fake)
    return fake


# ---------------------------------------------------------------------------
# Scenario builders
# ---------------------------------------------------------------------------


def run_worker(app: FastAPI, engine: Engine, *, max_passes: int = 40) -> Any:
    """Drive the worker until an idle pass (the shared job table is not truncated)."""

    factory = sessionmaker(bind=engine, expire_on_commit=False)
    result: Any = None
    for _ in range(max_passes):
        result = worker_module.process_once(
            session_factory=factory,
            publish=lambda _message: None,
            settings=app.state.settings,
        )
        if result.jobs_processed == 0:
            break
    return result


def configure_email_settings(
    session: Session,
    *,
    host: str = "smtp.example.com",
    port: int = 587,
    tls_mode: str = "STARTTLS",
    username: str | None = "mailer",
    password: str | None = SENT_PASSWORD,
    from_address: str = "billing@example.com",
    from_name: str = "Warehouse Two",
) -> CompanyEmailSetting:
    """Store configured SMTP settings through the service (audited, flushed)."""

    cipher = FieldCipher.from_settings(get_settings())
    return EmailSettingsService(session, cipher=cipher).update_settings(
        actor="admin",
        host=host,
        port=port,
        tls_mode=tls_mode,
        username=username,
        password=password,
        from_address=from_address,
        from_name=from_name,
    )


def make_email_customer(
    client: TestClient,
    *,
    code: str = "CUS-EMAIL",
    name: str = "Billing Customer Ltd",
    email: str | None = "billing@customer.example",
) -> dict[str, Any]:
    """Create one customer through the HTTP API with an optional email."""

    return create_customer(client, code=code, name=name, email=email)


def make_statement(
    session: Session,
    storage: AttachmentStorage,
    *,
    customer_id: uuid.UUID,
    status: str = "RENDERED",
    pdf_bytes: bytes = STATEMENT_PDF_BYTES,
    closing_balance: str = "123.45",
    version: int = 1,
    period_from: date = date(2026, 11, 1),
    period_to: date = date(2026, 11, 30),
) -> Statement:
    """One version-1 statement; ``RENDERED`` rows carry the stored blob."""

    run = StatementRun(
        period_from=period_from,
        period_to=period_to,
        selection_kind="LIST",
        customer_ids=[str(customer_id)],
        created_by="test",
        updated_by="test",
    )
    session.add(run)
    session.flush()
    statement = Statement(
        statement_run_id=run.id,
        customer_id=customer_id,
        version=version,
        period_from=period_from,
        period_to=period_to,
        opening_balance=Decimal("0"),
        closing_balance=Decimal(closing_balance),
        status=status,
        created_by="test",
        updated_by="test",
    )
    if status == "RENDERED":
        stored = storage.store_stream(io.BytesIO(pdf_bytes), max_bytes=20 * 1024 * 1024)
        statement.sha256 = stored.sha256
        statement.byte_size = stored.byte_size
        statement.rendered_at = datetime.now(UTC)
    session.add(statement)
    session.flush()
    return statement


def make_sales_invoice(
    client: TestClient,
    session: Session,
    *,
    email: str | None = "billing@example.com",
) -> SalesInvoice:
    """Issue one real sales invoice through the public sales services.

    Uses the sales test world (stock in, order, acknowledgement, shipment,
    dispatch) and sets the customer's email so the recipient snapshot has an
    address.
    """

    w = sales_world(client, session)
    order, shipment = shipped_order(client, w, quantity="2")
    body = issue_invoice_ok(client, order, [inv_line(order, shipment["lines"][0]["id"], "2")])
    session.expire_all()
    customer = session.get(Customer, uuid.UUID(w["customer"]["id"]))
    assert customer is not None
    customer.email = email
    session.commit()
    invoice = session.get(SalesInvoice, uuid.UUID(body["id"]))
    assert invoice is not None
    return invoice


def make_acknowledgement_order(
    client: TestClient,
    session: Session,
    *,
    email: str | None = "orders@customer.example",
    acknowledge: bool = True,
    required_date: str | None = "2027-01-15",
) -> SalesOrder:
    """One real sales order with an emailable customer, acknowledged by default.

    ``acknowledge=False`` builds the refusal fixture: the emailing provider
    applies the acknowledgement PDF route's acknowledged-only rule, so an
    entered-but-unacknowledged order must fail at enqueue rather than queue a
    broken send.
    """
    w = world(client, email=email)
    order = standard_so(client, w, required_date=required_date)
    if acknowledge:
        response = command(client, order["id"], "acknowledge")
        assert response.status_code == 200, response.text
    session.expire_all()
    row = session.get(SalesOrder, uuid.UUID(order["id"]))
    assert row is not None
    return row


__all__ = [
    "EMAIL_OUTBOX_URL",
    "EMAIL_SETTINGS_URL",
    "EMAIL_TEMPLATES",
    "SENT_PASSWORD",
    "STATEMENT_PDF_BYTES",
    "FakeSmtpTransport",
    "SentMail",
    "configure_email_settings",
    "ensure_document_defaults",
    "make_acknowledgement_order",
    "make_email_customer",
    "make_sales_invoice",
    "make_statement",
    "run_worker",
    "seed_emailing_defaults",
]
