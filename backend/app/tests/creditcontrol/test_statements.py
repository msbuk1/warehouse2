"""Statement build maths tests (feature 25, chunk 1).

Covers the dated reconstruction (opening + movements = closing, current-
status exclusions), the equivalence of the closing balance at today to
``customer_unpaid_total - customer_unapplied_credit_total`` (balances.py),
ageing-at-statement-end with the credit-held footer, and the preview
endpoint permissions. Dated documents are posted through the public
services with ``document_date``/``today`` pinned (the sales/finance suites'
pattern), so every line lands on a chosen date.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.creditcontrol.statements import build
from app.domains.finance.payments.models import PartyCredit
from app.domains.finance.payments.services import PaymentService, ReceiptAllocationInput
from app.domains.sales.invoices.balances import (
    customer_unapplied_credit_total,
    customer_unpaid_total,
)
from app.tests.creditcontrol.conftest import (
    issue_dated_credit_note,
    issue_dated_invoice,
    post_dated_receipt,
    post_dated_writeoff,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.sales.test_sales_invoices import sales_world

PASSWORD = "statement-password-123"


def _customer_id(w: dict[str, Any]) -> uuid.UUID:
    return uuid.UUID(w["customer"]["id"])


def test_statement_closing_at_today_equals_unpaid_less_unapplied(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Equivalence: invoices, applied CN, receipts, overpayment, write-off."""
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    inv1 = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=70))
    inv2 = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=50))
    inv3 = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=20))
    # Each invoice: 5 x 10.00 + 20% VAT = 60.00.
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "60.00",
        today - timedelta(days=40),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv1.id, amount=Decimal("60.00"))],
    )
    issue_dated_credit_note(creditcontrol_session, inv2, "1", today - timedelta(days=30))
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "18.00",
        today - timedelta(days=15),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv2.id, amount=Decimal("18.00"))],
    )
    # Overpayment on inv3 leaves 15.00 unapplied credit on account.
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "75.00",
        today - timedelta(days=10),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv3.id, amount=Decimal("60.00"))],
    )
    post_dated_writeoff(creditcontrol_session, inv2, "10.00", today - timedelta(days=5))

    result = build(creditcontrol_session, customer_id, today - timedelta(days=180), today)

    unpaid = customer_unpaid_total(creditcontrol_session, customer_id)
    unapplied = customer_unapplied_credit_total(creditcontrol_session, customer_id)
    assert unapplied == Decimal("15.00")
    assert unpaid == Decimal("20.00")  # inv2 open: 60 - 12 (CN) - 18 - 10
    assert result.closing_balance == unpaid - unapplied == Decimal("5.00")
    assert result.opening_balance == Decimal("0.00")
    # Ageing at today sees only inv2's remaining 20.
    assert result.ageing.total == Decimal("20.00")
    assert result.credit_held_footer == Decimal("15.00")


def test_statement_opening_plus_movements_equals_closing_across_periods(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Period 1 closing becomes period 2 opening; running balances chain."""
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    inv_a = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=60))
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "20.00",
        today - timedelta(days=40),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv_a.id, amount=Decimal("20.00"))],
    )
    inv_b = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=20))
    issue_dated_credit_note(creditcontrol_session, inv_b, "1", today - timedelta(days=10))

    period1 = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=90),
        today - timedelta(days=31),
    )
    period2 = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=30),
        today,
    )

    assert period1.opening_balance == Decimal("0.00")
    assert [line.kind for line in period1.lines] == ["INVOICE", "RECEIPT"]
    assert period1.lines[0].running_balance == Decimal("60.00")
    assert period1.lines[1].running_balance == Decimal("40.00")
    assert period1.closing_balance == Decimal("40.00")

    assert period2.opening_balance == period1.closing_balance
    assert [line.kind for line in period2.lines] == ["INVOICE", "CREDIT_NOTE"]
    assert period2.lines[0].running_balance == Decimal("100.00")
    assert period2.lines[1].running_balance == Decimal("88.00")
    assert period2.closing_balance == Decimal("88.00")
    # Running chain inside period 2 starts from its opening.
    expected = period2.opening_balance
    for line in period2.lines:
        expected += line.debit - line.credit
        assert line.running_balance == expected


def test_statement_excludes_reversed_receipt_in_both_periods(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Current-status convention: a reversed receipt never happened."""
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    invoice = issue_dated_invoice(
        admin_client, creditcontrol_session, w, today - timedelta(days=60)
    )
    receipt = post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "60.00",
        today - timedelta(days=50),
        allocations=[ReceiptAllocationInput(sales_invoice_id=invoice.id, amount=Decimal("60.00"))],
    )
    PaymentService(creditcontrol_session).reverse(
        "admin", receipt.id, today=today - timedelta(days=20)
    )
    creditcontrol_session.commit()

    period1 = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=90),
        today - timedelta(days=40),
    )
    period2 = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=39),
        today,
    )

    assert [line.kind for line in period1.lines] == ["INVOICE"]
    assert period1.closing_balance == Decimal("60.00")
    assert [line.kind for line in period2.lines] == []
    assert period2.opening_balance == Decimal("60.00")
    assert period2.closing_balance == Decimal("60.00")
    assert period2.ageing.total == Decimal("60.00")


def test_statement_ageing_buckets_at_statement_end_and_credit_held_footer(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Each bucket boundary lands in its bucket; prepayment lifts the footer."""
    end = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    # Due dates are document_date + NET30: pick document dates so each
    # invoice ages into exactly one bucket at ``end`` (1 x 12.00 each).
    for days_overdue_at_end in (0, 30, 31, 90, 120, 121):
        due = end - timedelta(days=days_overdue_at_end)
        issue_dated_invoice(
            admin_client,
            creditcontrol_session,
            w,
            due - timedelta(days=30),
            quantity="1",
        )
    # Prepayment with no allocation: closing drops, ageing does not.
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "30.00",
        end - timedelta(days=5),
        is_prepayment=True,
    )

    result = build(creditcontrol_session, customer_id, end - timedelta(days=200), end)

    assert result.ageing.as_at == end
    assert result.ageing.current == Decimal("12.00")
    assert result.ageing.days_1_30 == Decimal("12.00")
    assert result.ageing.days_31_60 == Decimal("12.00")
    assert result.ageing.days_61_90 == Decimal("12.00")
    assert result.ageing.days_91_120 == Decimal("12.00")
    assert result.ageing.over_120 == Decimal("12.00")
    assert result.ageing.total == Decimal("72.00")
    assert result.closing_balance == Decimal("42.00")
    assert result.credit_held_footer == Decimal("30.00")
    assert result.credit_held_footer == result.ageing.total - result.closing_balance


def test_statement_ageing_standalone_credit_uses_payment_origin_date(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Stand-alone credit application ages from its origin payment date.

    The application itself carries no date (repeat applications merge into
    one allocation row), so ageing counts the merged 15.00 from the origin
    receipt date — already effective at a statement end after that date.
    """
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    inv1 = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=40))
    inv2 = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=30))
    receipt = post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "75.00",
        today - timedelta(days=20),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv1.id, amount=Decimal("60.00"))],
    )
    credit = creditcontrol_session.execute(
        select(PartyCredit).where(PartyCredit.source_payment_id == receipt.id)
    ).scalar_one()
    service = PaymentService(creditcontrol_session)
    service.apply_customer_credit(
        "admin", credit.id, sales_invoice_id=inv2.id, amount=Decimal("10.00")
    )
    creditcontrol_session.commit()
    merged = service.apply_customer_credit(
        "admin", credit.id, sales_invoice_id=inv2.id, amount=Decimal("5.00")
    )
    creditcontrol_session.commit()
    assert merged.allocation.amount == Decimal("15.00")  # merged, not two rows

    result = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=90),
        today - timedelta(days=10),
    )
    assert result.ageing.total == Decimal("45.00")  # inv2 60 - 15 credit-sourced
    assert result.closing_balance == Decimal("45.00")


def test_statement_ageing_standalone_credit_uses_credit_note_origin_date(
    admin_client: TestClient, creditcontrol_session: Session
) -> None:
    """Credit-note-sourced credit ages from the credit note's document date."""
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)

    inv_a = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=60))
    inv_b = issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=55))
    post_dated_receipt(
        creditcontrol_session,
        customer_id,
        "60.00",
        today - timedelta(days=50),
        allocations=[ReceiptAllocationInput(sales_invoice_id=inv_a.id, amount=Decimal("60.00"))],
    )
    # inv_a is fully paid: a 24.00 credit note is entirely unapplied credit.
    note = issue_dated_credit_note(creditcontrol_session, inv_a, "2", today - timedelta(days=40))
    assert note.party_credit_id is not None
    PaymentService(creditcontrol_session).apply_customer_credit(
        "admin", note.party_credit_id, sales_invoice_id=inv_b.id, amount=Decimal("24.00")
    )
    creditcontrol_session.commit()

    result = build(
        creditcontrol_session,
        customer_id,
        today - timedelta(days=90),
        today - timedelta(days=30),
    )
    assert result.ageing.total == Decimal("36.00")  # inv_b 60 - 24 credit-sourced
    assert result.closing_balance == Decimal("36.00")


def test_statement_preview_endpoint_permissions(
    admin_client: TestClient,
    creditcontrol_client: TestClient,
    creditcontrol_session: Session,
    platform_engine: Engine,
) -> None:
    """FINANCE/OPERATIONS may preview (statements:view); VIEWER may not."""
    today = date.today()
    w = sales_world(admin_client, creditcontrol_session)
    customer_id = _customer_id(w)
    issue_dated_invoice(admin_client, creditcontrol_session, w, today - timedelta(days=10))

    params = {
        "customer_id": str(customer_id),
        "from": (today - timedelta(days=30)).isoformat(),
        "to": today.isoformat(),
    }
    url = "/api/v1/creditcontrol/statements/preview"

    response = admin_client.get(url, params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    assert Decimal(str(body["opening_balance"])) == Decimal("0.00")
    assert Decimal(str(body["closing_balance"])) == Decimal("60.00")
    assert body["lines"][0]["type"] == "INVOICE"
    assert Decimal(str(body["lines"][0]["debit"])) == Decimal("60.00")
    assert Decimal(str(body["lines"][0]["running_balance"])) == Decimal("60.00")
    assert Decimal(str(body["ageing"]["total"])) == Decimal("60.00")

    create_user(
        creditcontrol_session,
        login="cc-finance",
        password=PASSWORD,
        role_codes=["FINANCE"],
    )
    sign_in(creditcontrol_client, platform_engine, "cc-finance", PASSWORD)
    assert creditcontrol_client.get(url, params=params).status_code == 200

    create_user(
        creditcontrol_session,
        login="cc-ops",
        password=PASSWORD,
        role_codes=["OPERATIONS"],
    )
    sign_in(creditcontrol_client, platform_engine, "cc-ops", PASSWORD)
    assert creditcontrol_client.get(url, params=params).status_code == 200

    create_user(
        creditcontrol_session,
        login="cc-viewer",
        password=PASSWORD,
        role_codes=["VIEWER"],
    )
    sign_in(creditcontrol_client, platform_engine, "cc-viewer", PASSWORD)
    denied = creditcontrol_client.get(url, params=params)
    assert denied.status_code == 403, denied.text
