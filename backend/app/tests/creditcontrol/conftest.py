"""Fixtures for the credit-control tests (feature 25, chunk 1).

Mirrors the finance fixtures: truncate everything, then seed identity, the
ledger defaults and banking defaults for each test. The truncate also
removes the migration-0043 credit-control seeds, so the fixture re-seeds
them (the test-fixture mirror of that migration seed, like
``truncate_master_data`` mirroring the payment-method seed).
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.domains.finance.banking.services import seed_banking_defaults
from app.domains.finance.creditcontrol.models import (
    MessageTemplate,
    ReminderPolicy,
    ReminderPolicyStep,
)
from app.domains.finance.ledger.service import seed_ledger_defaults
from app.domains.finance.payments.models import Payment
from app.domains.finance.payments.services import PaymentService, ReceiptAllocationInput
from app.domains.identity.seed import seed_identity
from app.domains.partners.models import PaymentMethod
from app.domains.sales.invoices.models import SalesInvoice, WriteOffAllocation
from app.domains.sales.invoices.services import (
    CreditNoteLineInput,
    SalesInvoiceLineInput,
    SalesInvoiceService,
)
from app.domains.sales.invoices.writeoffs import WriteOffService
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import truncate_master_data
from app.tests.sales.test_sales_invoices import shipped_order

DEFAULT_TEMPLATE_CODE = "DEFAULT_REMINDER"
DEFAULT_POLICY_NAME = "Standard Credit Control"


def seed_creditcontrol_defaults(session: Session) -> None:
    """Mirror the migration-0043 seed after a truncate."""
    template = MessageTemplate(
        code=DEFAULT_TEMPLATE_CODE,
        subject="Payment reminder",
        body=(
            "Dear {{customer_name}}, our records show a closing balance of "
            "{{closing_balance}} for the period {{statement_period}}. "
            "The overdue amount is {{overdue_amount}}, oldest due "
            "{{oldest_due_date}}. Please arrange payment."
        ),
        is_active=True,
        version=1,
        created_by="system",
        updated_by="system",
    )
    session.add(template)
    session.flush()
    policy = ReminderPolicy(
        name=DEFAULT_POLICY_NAME,
        is_active=True,
        version=1,
        created_by="system",
        updated_by="system",
    )
    session.add(policy)
    session.flush()
    for days in (1, 7, 14):
        session.add(
            ReminderPolicyStep(
                policy_id=policy.id,
                template_id=template.id,
                days_overdue=days,
                interval_days=7,
                is_active=True,
            )
        )
    session.flush()


@pytest.fixture()
def creditcontrol_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_banking_defaults(session)
        seed_creditcontrol_defaults(session)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def creditcontrol_client(
    app: FastAPI,
    creditcontrol_session: Session,
    platform_engine: Engine,
) -> Iterator[TestClient]:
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
def admin_client(creditcontrol_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(creditcontrol_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return creditcontrol_client


# ---------------------------------------------------------------------------
# Dated scenario builders (public service APIs with document_date/today)
# ---------------------------------------------------------------------------


def payment_method_id(session: Session) -> uuid.UUID:
    method = session.execute(select(PaymentMethod).where(PaymentMethod.code == "BACS")).scalar_one()
    return method.id


def issue_dated_invoice(
    client: TestClient,
    session: Session,
    w: dict[str, Any],
    document_date: date,
    *,
    quantity: str = "5",
) -> SalesInvoice:
    """Ship an order and invoice it at ``document_date`` via the service."""
    order, shipment = shipped_order(client, w, quantity=quantity)
    invoice = SalesInvoiceService(session).issue(
        "admin",
        sales_order_id=uuid.UUID(order["id"]),
        lines=[
            SalesInvoiceLineInput(
                sales_order_line_id=uuid.UUID(order["lines"][0]["id"]),
                quantity=Decimal(quantity),
                shipment_line_id=uuid.UUID(shipment["lines"][0]["id"]),
            )
        ],
        document_date=document_date,
        today=document_date,
    )
    session.commit()
    return invoice


def post_dated_receipt(
    session: Session,
    customer_id: uuid.UUID,
    amount: str,
    document_date: date,
    *,
    allocations: list[ReceiptAllocationInput] | None = None,
    is_prepayment: bool = False,
) -> Payment:
    """Post a customer receipt at ``document_date`` via the payment service."""
    payment = PaymentService(session).post_receipt(
        "admin",
        customer_id=customer_id,
        payment_method_id=payment_method_id(session),
        amount=Decimal(amount),
        allocations=allocations or [],
        document_date=document_date,
        is_prepayment=is_prepayment,
        today=document_date,
    )
    session.commit()
    return payment


def issue_dated_credit_note(
    session: Session,
    original: SalesInvoice,
    quantity: str,
    document_date: date,
) -> SalesInvoice:
    """Issue a credit note against ``original`` at ``document_date``."""
    note = SalesInvoiceService(session).issue_credit_note(
        "admin",
        original_invoice_id=original.id,
        lines=[
            CreditNoteLineInput(
                sales_invoice_line_id=original.lines[0].id,
                quantity=Decimal(quantity),
            )
        ],
        document_date=document_date,
        today=document_date,
    )
    session.commit()
    return note


def post_dated_writeoff(
    session: Session,
    invoice: SalesInvoice,
    amount: str,
    document_date: date,
) -> WriteOffAllocation:
    """Write off part of ``invoice`` at ``document_date``."""
    allocation = WriteOffService(session).post(
        "admin",
        sales_invoice_id=invoice.id,
        amount=Decimal(amount),
        reason_code="BAD_DEBT",
        reason_text="Customer insolvent; balance uncollectible.",
        document_date=document_date,
        today=document_date,
    )
    session.commit()
    return allocation


# Re-exported for tests that build receipts (keeps one import path).
__all__ = [
    "DEFAULT_POLICY_NAME",
    "DEFAULT_TEMPLATE_CODE",
    "PaymentMethod",
    "issue_dated_credit_note",
    "issue_dated_invoice",
    "payment_method_id",
    "post_dated_receipt",
    "post_dated_writeoff",
    "seed_creditcontrol_defaults",
    "shipped_order",
]
