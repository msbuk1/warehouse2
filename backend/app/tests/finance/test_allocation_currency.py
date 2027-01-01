"""Feature 32 slice 4a — allocation realised FX (32C).

Rule IDs from feature 32: FX-06 (payment rate resolution at the resolved
cash date, and the realised exchange difference measured against booked
base), FX-07 (allocation differences touch only ``FX_REALISED``) and
FX-01 (journal lines stay base-only), plus the two slice-4 regression
pins: sterling behaviour unchanged and the section 15 flag-off path
unchanged. The module reuses the ``fx_*`` fixtures of
``test_document_currency`` so the currency reference rows and the ledger
defaults are seeded exactly the same way.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.db import get_db
from app.domains.finance.banking.services import seed_banking_defaults
from app.domains.finance.currency.models import Currency, ExchangeRate
from app.domains.finance.currency.service import seed_currency_defaults
from app.domains.finance.ledger.models import Account, JournalEntry, JournalLine
from app.domains.finance.ledger.service import seed_ledger_defaults
from app.domains.finance.payments.models import PartyCredit, Payment, PaymentAllocation
from app.domains.finance.payments.services import (
    ALLOCATION_FX_SOURCE_TYPE,
    PaymentService,
)
from app.domains.identity.seed import seed_identity
from app.domains.sales.invoices.models import SalesInvoice
from app.tests.finance.test_document_currency import (
    _activate,
    _enable_flag,
    _feed_rate,
    _fx_purchase,
)
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import idempotency_headers, truncate_master_data
from app.tests.purchasing.test_payments_returns import (
    alloc,
    invoice_status,
    payment_payload,
    post_payment,
    post_payment_ok,
    post_return_ok,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    journal_map,
    post_invoice_ok,
    received_po,
)
from app.tests.purchasing.test_purchase_orders import dec
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    create_shipment_ok,
    dispatch_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import (
    credit_line,
    get_invoice,
    issue_credit_note,
    issue_invoice_ok,
    post_receipt_ok,
    post_write_off_ok,
    receipt_alloc,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_invoices import inv_line as sales_inv_line
from app.tests.sales.test_sales_orders import (
    line_payload as sales_line_payload,
)
from app.tests.sales.test_sales_orders import (
    standard_so,
)

GBP = "GBP"
EUR = "EUR"

TWO_DP = Decimal("0.01")


# ---------------------------------------------------------------------------
# Fixtures (the test_document_currency pattern: identity, ledger, banking
# and currency reference rows seeded together)
# ---------------------------------------------------------------------------


@pytest.fixture()
def fx_session(platform_engine: Engine) -> Iterator[Session]:
    """Reset the database and seed identity, ledger, banking and currencies."""

    truncate_master_data(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        seed_banking_defaults(session)
        seed_currency_defaults(session)
        session.commit()
        yield session
        session.rollback()
    truncate_master_data(platform_engine)


@pytest.fixture()
def fx_client(
    app: FastAPI,
    fx_session: Session,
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
def fx_admin_client(fx_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(fx_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return fx_client


def _to_base(value: Any, rate: Decimal) -> Decimal:
    """Independent base conversion: FC divided by the rate, 2 dp HALF_UP."""
    return (dec(value) / rate).quantize(TWO_DP, rounding=ROUND_HALF_UP)


def _count(session: Session, model: Any) -> int:
    return int(session.execute(select(func.count()).select_from(model)).scalar_one())


def _payment_count(session: Session) -> int:
    session.expire_all()
    return _count(session, Payment)


def _rate_rows(session: Session) -> int:
    session.expire_all()
    return _count(session, ExchangeRate)


def _journal_count(session: Session) -> int:
    session.expire_all()
    return _count(session, JournalEntry)


def _control_balance(session: Session, code: str) -> Decimal:
    """Posted base balance of one control account, summed from journal lines.

    Reversal pairs (original plus mirror) net to zero, so every line counts.
    """

    session.expire_all()
    rows = session.execute(
        select(JournalLine.debit, JournalLine.credit)
        .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
        .join(Account, JournalLine.account_id == Account.id)
        .where(Account.code == code)
    ).all()
    return sum((debit - credit for debit, credit in rows), Decimal("0.00"))


def _credit_row(session: Session, credit_id: str) -> PartyCredit:
    session.expire_all()
    credit = session.get(PartyCredit, uuid.UUID(credit_id))
    assert credit is not None
    return credit


def _allocation_row(session: Session, allocation_id: str) -> PaymentAllocation:
    session.expire_all()
    row = session.get(PaymentAllocation, uuid.UUID(allocation_id))
    assert row is not None
    return row


def _allocation_journals(session: Session, allocation_id: str) -> list[JournalEntry]:
    """FX journals posted by one no-cash allocation (32C D-C6)."""
    session.expire_all()
    return list(
        session.execute(
            select(JournalEntry)
            .where(
                JournalEntry.source_type == ALLOCATION_FX_SOURCE_TYPE,
                JournalEntry.source_id.like(f"{allocation_id}:%"),
            )
            .order_by(JournalEntry.created_at, JournalEntry.id)
        )
        .scalars()
        .all()
    )


def _fx_sales_invoice(
    client: TestClient,
    w: dict[str, Any],
    *,
    unit_price: str = "83.33",
    quantity: str = "1",
) -> dict[str, Any]:
    """Issue a EUR sales invoice from a dispatched EUR sales order."""
    stock_in(client, w)
    order = standard_so(
        client,
        w,
        currency_code=EUR,
        lines=[
            sales_line_payload(
                w["product"]["id"],
                quantity=quantity,
                unit_price=unit_price,
                vat_code_id=w["vat"]["id"],
            )
        ],
    )
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    return issue_invoice_ok(
        client, order, [sales_inv_line(order, shipment["lines"][0]["id"], quantity)]
    )


# ---------------------------------------------------------------------------
# FX-06 — payment rate resolution
# ---------------------------------------------------------------------------


def test_FX_06_payment_rate_defaults_from_feed_at_payment_date(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The rate resolves on the resolved cash date, walking back seven days."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _activate(fx_session, "USD")
    _activate(fx_session, "JPY")
    today = date.today()
    # EUR has a row on the payment date and an older neighbour: the date
    # itself wins, never the older row and never a later one.
    _feed_rate(fx_session, EUR, today - timedelta(days=6), "1.200000000000")
    _feed_rate(fx_session, EUR, today, "1.250000000000")
    # USD only has a row outside the seven-day window; JPY one inside it.
    _feed_rate(fx_session, "USD", today - timedelta(days=8), "1.300000000000")
    _feed_rate(fx_session, "JPY", today - timedelta(days=6), "200.000000000000")
    w = invoice_world(fx_admin_client, fx_session)
    supplier_id = w["supplier"]["id"]

    on_date = post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            "100.00",
            is_prepayment=True,
            currency_code=EUR,
            document_date=today.isoformat(),
        ),
    )
    assert on_date["currency_code"] == EUR
    assert dec(on_date["exchange_rate"]) == Decimal("1.25")
    assert on_date["rate_source"] == "FEED"
    assert on_date["forward_contract_ref"] is None
    assert dec(on_date["amount_base"]) == Decimal("80.00")  # 100 / 1.25

    # Unapplied cash is held as credit at the origin rate and base (D-C7).
    assert on_date["party_credit_id"] is not None
    credit = _credit_row(fx_session, str(on_date["party_credit_id"]))
    assert credit.currency_code == EUR
    assert dec(credit.exchange_rate) == Decimal("1.25")
    assert dec(credit.amount_base) == Decimal("80.00")

    walked_back = post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            "1000.00",
            is_prepayment=True,
            currency_code="JPY",
            document_date=today.isoformat(),
        ),
    )
    assert dec(walked_back["exchange_rate"]) == Decimal("200")
    assert walked_back["rate_source"] == "FEED"
    assert dec(walked_back["amount_base"]) == Decimal("5.00")  # 1000 / 200

    too_old = post_payment(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            "100.00",
            is_prepayment=True,
            currency_code="USD",
            document_date=today.isoformat(),
        ),
    )
    assert too_old.status_code == 422, too_old.text
    error = too_old.json()["error"]
    assert error["code"] == "missing_exchange_rate"
    assert error["details"]["currency_code"] == "USD"
    # Nothing was written for the refused payment.
    assert _payment_count(fx_session) == 2


# ---------------------------------------------------------------------------
# FX-06 / FX-07 / FX-01 — the cash journal in base
# ---------------------------------------------------------------------------


def _fx_supplier_settlement(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> dict[str, Any]:
    """EUR invoice at 1.20, settled in full by an EUR payment at 1.25."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, _grn, invoice = _fx_purchase(fx_admin_client, w, reference="INV-32C-4A")
    total = dec(invoice["grand_total"])
    return post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            w["supplier"]["id"],
            str(total),
            allocations=[alloc(invoice["id"], str(total))],
            currency_code=EUR,
            exchange_rate="1.250000000000",
            rate_source="MANUAL",
        ),
    )


def test_FX_06_supplier_payment_favourable_rate_credits_fx_realised(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C5: control releases booked base, bank spends the payment's base."""
    payment = _fx_supplier_settlement(fx_admin_client, fx_session, monkeypatch)
    invoice_rate = Decimal("1.20")
    pay_rate = Decimal("1.25")
    invoice_total = dec(payment["allocations"][0]["amount"])
    control = _to_base(invoice_total, invoice_rate)
    bank = _to_base(invoice_total, pay_rate)
    gain = control - bank
    assert gain > Decimal("0")

    assert dec(payment["exchange_rate"]) == pay_rate
    assert payment["rate_source"] == "MANUAL"
    assert dec(payment["amount_base"]) == bank

    line = payment["allocations"][0]
    assert dec(line["amount_base"]) == control
    assert dec(line["funding_base"]) == bank

    lines = journal_map(platform_engine, str(payment["journal_entry_id"]))
    assert lines == {
        "2100": (control, Decimal("0.00")),
        "1100": (Decimal("0.00"), bank),
        "5730": (Decimal("0.00"), gain),  # Cr FX: the euro cost less sterling
    }


def test_FX_07_allocation_never_touches_unrealised_role(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """FX-07: slice-4 postings reach 5730 only; 5735 has no caller yet."""
    payment = _fx_supplier_settlement(fx_admin_client, fx_session, monkeypatch)
    lines = journal_map(platform_engine, str(payment["journal_entry_id"]))
    assert "5735" not in lines
    assert "5730" in lines


def test_FX_01_allocation_fx_journals_stay_base_currency(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """FX-01: an FC settlement writes no currency or rate on journal_line."""
    payment = _fx_supplier_settlement(fx_admin_client, fx_session, monkeypatch)
    invoice_total = dec(payment["allocations"][0]["amount"])
    control = _to_base(invoice_total, Decimal("1.20"))
    with Session(platform_engine, expire_on_commit=False) as session:
        rows = list(
            session.execute(
                select(JournalLine).where(
                    JournalLine.journal_entry_id == uuid.UUID(str(payment["journal_entry_id"]))
                )
            )
            .scalars()
            .all()
        )
    # The schema carries no currency or rate column at all (FX-01)...
    assert "currency_code" not in JournalLine.__table__.columns
    assert "exchange_rate" not in JournalLine.__table__.columns
    # ...and the foreign-currency settlement posted base amounts only.
    assert len(rows) == 3
    assert sum((row.debit for row in rows), Decimal("0.00")) == control
    assert sum((row.credit for row in rows), Decimal("0.00")) == control


def test_FX_06_allocation_currency_mismatch_refused(
    fx_admin_client: TestClient,
    fx_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C9: an allocation that would cross currencies is a 422."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, _grn, invoice = _fx_purchase(fx_admin_client, w, reference="INV-32C-MISMATCH")
    total = dec(invoice["grand_total"])

    refused = post_payment(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            w["supplier"]["id"],
            str(total),
            allocations=[alloc(invoice["id"], str(total))],
            currency_code=GBP,
        ),
    )
    assert refused.status_code == 422, refused.text
    error = refused.json()["error"]
    assert error["code"] == "allocation_currency_mismatch"
    assert error["details"]["currency_code"] == GBP
    assert error["details"]["invoice_currency_code"] == EUR
    # Refused at preparation: no payment row, no journal.
    assert _payment_count(fx_session) == 0


# ---------------------------------------------------------------------------
# FX-06 — no-cash allocations (32C section 6.2/6.3, D-C6/D-C7/D-C8/D-C11)
# ---------------------------------------------------------------------------


def test_FX_06_credit_application_posts_fx_only_when_difference_nonzero(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C6/section 6.2: a non-zero difference posts the two-sided entry;
    a zero difference posts nothing at all."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = sales_world(fx_admin_client, fx_session)

    # Section 6.2 worked example: EUR100 invoice booked at 1.20 (83.33),
    # unapplied cash of EUR100 at 1.25 held as credit with base 80.00.
    invoice = _fx_sales_invoice(fx_admin_client, w)
    assert invoice["currency_code"] == EUR
    assert dec(invoice["grand_total"]) == Decimal("100.00")
    assert dec(invoice["grand_total_base"]) == Decimal("83.33")

    receipt = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "100.00",
        currency_code=EUR,
        exchange_rate="1.250000000000",
        rate_source="MANUAL",
    )
    assert receipt["party_credit_id"] is not None
    credit = _credit_row(fx_session, str(receipt["party_credit_id"]))
    assert credit.currency_code == EUR
    assert dec(credit.exchange_rate) == Decimal("1.25")
    assert dec(credit.amount_base) == Decimal("80.00")

    journals_before = _journal_count(fx_session)
    applied = fx_admin_client.post(
        f"/api/v1/party-credits/{receipt['party_credit_id']}/apply",
        json={"sales_invoice_id": invoice["id"], "amount": "100.00"},
        headers=idempotency_headers(),
    )
    assert applied.status_code == 200, applied.text
    allocation = _allocation_row(fx_session, str(applied.json()["allocation_id"]))
    assert allocation.source_type == "PARTY_CREDIT"
    assert dec(allocation.amount_base) == Decimal("83.33")
    assert dec(allocation.funding_base) == Decimal("80.00")
    assert _journal_count(fx_session) == journals_before + 1
    journals = _allocation_journals(fx_session, str(allocation.id))
    assert len(journals) == 1
    assert journal_map(platform_engine, str(journals[0].id)) == {
        "1200": (Decimal("0.00"), Decimal("3.33")),  # Cr AR control 3.33
        "5730": (Decimal("3.33"), Decimal("0.00")),  # Dr FX loss 3.33
    }

    # Same invoice and credit rates: frozen base equals booked base, so the
    # application posts no journal at all.
    invoice_two = _fx_sales_invoice(fx_admin_client, w)
    assert dec(invoice_two["grand_total"]) == Decimal("100.00")
    assert dec(invoice_two["grand_total_base"]) == Decimal("83.33")
    receipt_two = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "100.00",
        currency_code=EUR,
        exchange_rate="1.200000000000",
        rate_source="MANUAL",
    )
    credit_two = _credit_row(fx_session, str(receipt_two["party_credit_id"]))
    assert dec(credit_two.amount_base) == Decimal("83.33")

    journals_before = _journal_count(fx_session)
    applied_two = fx_admin_client.post(
        f"/api/v1/party-credits/{receipt_two['party_credit_id']}/apply",
        json={"sales_invoice_id": invoice_two["id"], "amount": "100.00"},
        headers=idempotency_headers(),
    )
    assert applied_two.status_code == 200, applied_two.text
    allocation_two = _allocation_row(fx_session, str(applied_two.json()["allocation_id"]))
    assert dec(allocation_two.amount_base) == Decimal("83.33")
    assert dec(allocation_two.funding_base) == Decimal("83.33")
    assert _journal_count(fx_session) == journals_before
    assert _allocation_journals(fx_session, str(allocation_two.id)) == []


def test_FX_06_debit_note_application_splits_fx_when_rates_differ(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C2/D-C4/D-C6: the debit note funds at its frozen rate and the
    invoice releases its booked base; the split posts to FX_REALISED."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, grn, invoice = _fx_purchase(fx_admin_client, w, reference="INV-32C-DN")
    total = dec(invoice["grand_total"])
    assert total == Decimal("60.00")
    assert dec(invoice["grand_total_base"]) == Decimal("50.00")

    returned = post_return_ok(
        fx_admin_client,
        return_payload(
            grn,
            invoice,
            quantity="5",
            exchange_rate="1.250000000000",
            rate_source="MANUAL",
        ),
    )
    debit = returned["debit_note"]
    assert debit is not None
    assert dec(debit["grand_total"]) == total
    assert dec(debit["grand_total_base"]) == Decimal("48.00")

    fx_session.expire_all()
    applied = PaymentService(fx_session).apply_debit_note(
        "admin",
        debit_note_id=uuid.UUID(str(debit["id"])),
        amount=total,
        reason="Settle invoice",
    )
    fx_session.commit()
    allocation = applied.allocation
    assert allocation.source_type == "DEBIT_NOTE"
    assert dec(allocation.amount_base) == Decimal("50.00")
    assert dec(allocation.funding_base) == Decimal("48.00")
    assert invoice_status(fx_admin_client, str(invoice["id"])) == "PAID"
    journals = _allocation_journals(fx_session, str(allocation.id))
    assert len(journals) == 1
    assert journal_map(platform_engine, str(journals[0].id)) == {
        "2100": (Decimal("2.00"), Decimal("0.00")),  # Dr AP control 2.00
        "5730": (Decimal("0.00"), Decimal("2.00")),  # Cr FX gain 2.00
    }


def test_FX_06_credit_note_application_measures_against_original_booked_base(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C8/section 6.3: the note releases the original invoice's booked base
    with the remainder rule and posts the difference at issue."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = sales_world(fx_admin_client, fx_session)
    invoice = _fx_sales_invoice(fx_admin_client, w, unit_price="20.00", quantity="5")
    assert invoice["currency_code"] == EUR
    assert dec(invoice["grand_total"]) == Decimal("120.00")
    assert dec(invoice["grand_total_base"]) == Decimal("100.00")

    response = issue_credit_note(
        fx_admin_client,
        invoice["id"],
        [credit_line(invoice, "2")],
        exchange_rate="1.250000000000",
        rate_source="MANUAL",
    )
    assert response.status_code == 201, response.text
    note = response.json()
    assert dec(note["applied_amount"]) == Decimal("48.00")
    assert dec(note["unapplied_amount"]) == Decimal("0.00")
    assert dec(note["grand_total_base"]) == Decimal("38.40")
    fx_session.expire_all()
    note_row = fx_session.get(SalesInvoice, uuid.UUID(str(note["id"])))
    assert note_row is not None
    # Released side: 48.00 at the original invoice rate 1.20 -> 40.00.
    assert dec(note_row.applied_amount_base) == Decimal("40.00")
    assert dec(note_row.unapplied_amount_base) == Decimal("0.00")
    assert journal_map(platform_engine, str(note["journal_entry_id"])) == {
        "4100": (Decimal("32.00"), Decimal("0.00")),  # Dr Revenue 32.00
        "2200": (Decimal("6.40"), Decimal("0.00")),  # Dr VAT 6.40
        "5730": (Decimal("1.60"), Decimal("0.00")),  # Dr FX loss 1.60
        "1200": (Decimal("0.00"), Decimal("40.00")),  # Cr AR 40.00
    }


def test_FX_06_reversal_mirrors_realised_fx_and_restores_bases(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C11: reversal mirrors the allocated FX entry exactly and restores
    the credit/invoice bases without re-measuring at the reversal date."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = invoice_world(fx_admin_client, fx_session)
    _po, _grn, invoice = _fx_purchase(fx_admin_client, w, reference="INV-32C-REV")
    total = dec(invoice["grand_total"])
    assert total == Decimal("60.00")

    payment = post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            w["supplier"]["id"],
            str(total),
            is_prepayment=True,
            currency_code=EUR,
            exchange_rate="1.250000000000",
            rate_source="MANUAL",
        ),
    )
    assert payment["party_credit_id"] is not None
    applied = fx_admin_client.post(
        f"/api/v1/party-credits/{payment['party_credit_id']}/apply",
        json={"purchase_invoice_id": invoice["id"], "amount": str(total)},
        headers=idempotency_headers(),
    )
    assert applied.status_code == 200, applied.text
    allocation_id = str(applied.json()["allocation_id"])
    allocation = _allocation_row(fx_session, allocation_id)
    assert dec(allocation.amount_base) == Decimal("50.00")
    assert dec(allocation.funding_base) == Decimal("48.00")
    journals = _allocation_journals(fx_session, allocation_id)
    assert len(journals) == 1
    original_id = journals[0].id
    assert journal_map(platform_engine, str(original_id)) == {
        "2100": (Decimal("2.00"), Decimal("0.00")),
        "5730": (Decimal("0.00"), Decimal("2.00")),
    }

    fx_session.expire_all()
    reversed_row = PaymentService(fx_session).reverse_standalone_allocation(
        "admin", uuid.UUID(allocation_id), reason="Applied in error"
    )
    fx_session.commit()
    assert reversed_row.status == "REVERSED"
    row = _allocation_row(fx_session, allocation_id)
    assert row.status == "REVERSED"
    assert dec(row.amount_base) == Decimal("50.00")
    assert dec(row.funding_base) == Decimal("48.00")
    credit = _credit_row(fx_session, str(payment["party_credit_id"]))
    assert credit.status == "OPEN"
    assert dec(credit.applied_amount) == Decimal("0.00")
    assert dec(credit.remaining_amount) == total
    assert dec(credit.amount_base) == Decimal("48.00")
    assert invoice_status(fx_admin_client, str(invoice["id"])) == "RECORDED"

    fx_session.expire_all()
    original = fx_session.get(JournalEntry, original_id)
    assert original is not None and original.status == "REVERSED"
    assert original.reversed_by_id is not None
    mirror = fx_session.get(JournalEntry, original.reversed_by_id)
    assert mirror is not None
    assert journal_map(platform_engine, str(mirror.id)) == {
        "2100": (Decimal("0.00"), Decimal("2.00")),
        "5730": (Decimal("2.00"), Decimal("0.00")),
    }
    active = int(
        fx_session.execute(
            select(func.count())
            .select_from(PaymentAllocation)
            .where(
                PaymentAllocation.purchase_invoice_id == uuid.UUID(str(invoice["id"])),
                PaymentAllocation.status == "ACTIVE",
            )
        ).scalar_one()
    )
    assert active == 0


# ---------------------------------------------------------------------------
# FX-06 — the cash path (32C section 6.1 / section 7, D-C3/D-C4/D-C7)
# ---------------------------------------------------------------------------


def test_FX_06_receipt_allocation_posts_realised_fx_against_booked_base(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Section 6.1 worked example end to end: the receipt takes the bank at
    its own rate while the allocation releases the invoice's booked base, and
    the difference lands on 5730."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = sales_world(fx_admin_client, fx_session)

    # EUR100 invoice booked at r_inv = 1.20 -> booked base twin 83.33.
    invoice = _fx_sales_invoice(fx_admin_client, w)
    assert invoice["currency_code"] == EUR
    assert dec(invoice["grand_total"]) == Decimal("100.00")
    assert dec(invoice["grand_total_base"]) == Decimal("83.33")

    # EUR100 receipt at r_pay = 1.25 -> amount_base 80.00 (D-C4).
    receipt = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "100.00",
        [receipt_alloc(invoice["id"], "100.00")],
        currency_code=EUR,
        exchange_rate="1.250000000000",
        rate_source="MANUAL",
    )
    assert dec(receipt["amount_base"]) == Decimal("80.00")
    line = receipt["allocations"][0]
    assert dec(line["amount"]) == Decimal("100.00")
    assert dec(line["amount_base"]) == Decimal("83.33")  # released, D-C3
    assert dec(line["funding_base"]) == Decimal("80.00")

    assert journal_map(platform_engine, str(receipt["journal_entry_id"])) == {
        "1100": (Decimal("80.00"), Decimal("0.00")),  # Dr BANK 80.00
        "1200": (Decimal("0.00"), Decimal("83.33")),  # Cr AR control 83.33
        "5730": (Decimal("3.33"), Decimal("0.00")),  # Dr FX loss 3.33
    }

    detail = get_invoice(fx_admin_client, invoice["id"])
    assert detail["status"] == "PAID"
    assert dec(detail["open_balance"]) == Decimal("0.00")
    # Invariant 1: the invoice is settled with no base residue left behind.
    assert dec(invoice["grand_total_base"]) - dec(line["amount_base"]) == Decimal("0.00")


def test_FX_06_part_payment_releases_booked_base_and_final_allocation_takes_remainder(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C3/D-C4: two part receipts at different rates release booked base
    with the remainder rule, so the released bases sum to the header twin."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = sales_world(fx_admin_client, fx_session)
    invoice = _fx_sales_invoice(fx_admin_client, w)
    assert dec(invoice["grand_total"]) == Decimal("100.00")
    assert dec(invoice["grand_total_base"]) == Decimal("83.33")

    # First part receipt: 33.33 EUR at 1.25.
    part_one = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "33.33",
        [receipt_alloc(invoice["id"], "33.33")],
        currency_code=EUR,
        exchange_rate="1.250000000000",
        rate_source="MANUAL",
    )
    assert dec(part_one["amount_base"]) == Decimal("26.66")  # 33.33 / 1.25
    one = part_one["allocations"][0]
    assert dec(one["amount_base"]) == Decimal("27.78")  # round(33.33 / 1.20)
    assert dec(one["funding_base"]) == Decimal("26.66")
    assert journal_map(platform_engine, str(part_one["journal_entry_id"])) == {
        "1100": (Decimal("26.66"), Decimal("0.00")),
        "1200": (Decimal("0.00"), Decimal("27.78")),
        "5730": (Decimal("1.12"), Decimal("0.00")),
    }
    halfway = get_invoice(fx_admin_client, invoice["id"])
    assert dec(halfway["open_balance"]) == Decimal("66.67")

    # Second part receipt: the remainder 66.67 EUR at 1.30. Straight division
    # would give 55.56; D-C3 lands the last allocation on 55.55 so the bases
    # tie to the header twin exactly.
    part_two = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "66.67",
        [receipt_alloc(invoice["id"], "66.67")],
        currency_code=EUR,
        exchange_rate="1.300000000000",
        rate_source="MANUAL",
    )
    assert dec(part_two["amount_base"]) == Decimal("51.28")  # 66.67 / 1.30
    two = part_two["allocations"][0]
    assert dec(two["amount_base"]) == Decimal("55.55")  # 83.33 - 27.78
    assert dec(two["funding_base"]) == Decimal("51.28")
    assert journal_map(platform_engine, str(part_two["journal_entry_id"])) == {
        "1100": (Decimal("51.28"), Decimal("0.00")),
        "1200": (Decimal("0.00"), Decimal("55.55")),
        "5730": (Decimal("4.27"), Decimal("0.00")),
    }

    # Invariant 1: settled, the released bases equal the booked base twin.
    released = dec(one["amount_base"]) + dec(two["amount_base"])
    funding = dec(one["funding_base"]) + dec(two["funding_base"])
    assert released == dec(invoice["grand_total_base"]) == Decimal("83.33")
    assert funding == Decimal("77.94")
    settled = get_invoice(fx_admin_client, invoice["id"])
    assert settled["status"] == "PAID"
    assert dec(settled["open_balance"]) == Decimal("0.00")


def test_FX_06_unapplied_cash_holds_party_credit_at_origin_base(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-C7/section 7: unapplied cash is held as credit at the payment's own
    rate and base, and before application the control balance still agrees
    with the open invoice plus the signed credit (section 8 identity)."""
    _enable_flag(monkeypatch)
    _activate(fx_session, EUR)
    _feed_rate(fx_session, EUR, date.today(), "1.200000000000")
    w = sales_world(fx_admin_client, fx_session)
    invoice = _fx_sales_invoice(fx_admin_client, w)
    assert dec(invoice["grand_total_base"]) == Decimal("83.33")

    receipt = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "100.00",
        currency_code=EUR,
        exchange_rate="1.250000000000",
        rate_source="MANUAL",
    )
    assert receipt["party_credit_id"] is not None
    assert dec(receipt["amount_base"]) == Decimal("80.00")
    # The receipt itself is a cash pair only: no allocation, no FX line.
    assert journal_map(platform_engine, str(receipt["journal_entry_id"])) == {
        "1100": (Decimal("80.00"), Decimal("0.00")),  # Dr BANK 80.00
        "1200": (Decimal("0.00"), Decimal("80.00")),  # Cr AR control 80.00
    }
    credit = _credit_row(fx_session, str(receipt["party_credit_id"]))
    assert credit.currency_code == EUR
    assert dec(credit.exchange_rate) == Decimal("1.25")
    assert dec(credit.amount_base) == Decimal("80.00")
    assert dec(credit.remaining_amount) == Decimal("100.00")
    assert credit.status == "OPEN"

    # The invoice is untouched: still open at its booked base.
    detail = get_invoice(fx_admin_client, invoice["id"])
    assert detail["status"] != "PAID"
    assert dec(detail["open_balance"]) == Decimal("100.00")

    # Section 8 identity on base, before the application:
    #   control_balance == open booked base + signed unapplied credit base.
    control_base = _control_balance(fx_session, "1200")
    open_booked_base = dec(detail["grand_total_base"])
    assert control_base == Decimal("3.33")  # 83.33 - 80.00
    residual = control_base - (open_booked_base - dec(credit.amount_base))
    assert residual == Decimal("0.00")


def test_gbp_allocations_unchanged_by_slice_four(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
) -> None:
    """Flag-off GBP payments, held credit and credit application as before."""
    assert get_settings().multi_currency_enabled is False
    assert _rate_rows(fx_session) == 0

    w = invoice_world(fx_admin_client, fx_session)
    supplier_id = w["supplier"]["id"]
    po, grn = received_po(fx_admin_client, w, quantity="5")
    invoice_one = post_invoice_ok(
        fx_admin_client,
        invoice_payload(
            po,
            "INV-32C-4A-1",
            [inv_line(po, grn, quantity="5", unit_cost="12.0000")],
        ),
    )
    po_two, grn_two = received_po(fx_admin_client, w, quantity="5")
    invoice_two = post_invoice_ok(
        fx_admin_client,
        invoice_payload(
            po_two,
            "INV-32C-4A-2",
            [inv_line(po_two, grn_two, quantity="5", unit_cost="12.0000")],
        ),
    )
    total = dec(invoice_one["grand_total"])
    assert total == Decimal("72.00")

    # Full settlement: the pre-slice journal, byte for byte (P2P-30).
    settled = post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            str(total),
            allocations=[alloc(invoice_one["id"], str(total))],
        ),
    )
    assert settled["currency_code"] == GBP
    assert settled["exchange_rate"] is None
    assert settled["rate_source"] is None
    assert settled["forward_contract_ref"] is None
    assert dec(settled["amount_base"]) == total
    settled_line = settled["allocations"][0]
    assert dec(settled_line["amount"]) == total
    assert dec(settled_line["amount_base"]) == total
    assert dec(settled_line["funding_base"]) == total
    assert journal_map(platform_engine, str(settled["journal_entry_id"])) == {
        "2100": (total, Decimal("0.00")),
        "1100": (Decimal("0.00"), total),
    }

    # Cash beyond the open balance is held as credit at rate 1 (D-C7).
    held = post_payment_ok(
        fx_admin_client,
        payment_payload(fx_admin_client, supplier_id, "40.00", is_prepayment=True),
    )
    assert dec(held["amount_base"]) == Decimal("40.00")
    assert held["party_credit_id"] is not None
    credit = _credit_row(fx_session, str(held["party_credit_id"]))
    assert credit.currency_code == GBP
    assert credit.exchange_rate is None
    assert dec(credit.amount_base) == Decimal("40.00")
    assert journal_map(platform_engine, str(held["journal_entry_id"])) == {
        "2100": (Decimal("40.00"), Decimal("0.00")),
        "1100": (Decimal("0.00"), Decimal("40.00")),
    }

    # Applying held credit posts no journal, exactly as before (DEC-17).
    journals_before = _journal_count(fx_session)
    applied = fx_admin_client.post(
        f"/api/v1/party-credits/{credit.id}/apply",
        json={"purchase_invoice_id": invoice_two["id"], "amount": "40.00"},
        headers=idempotency_headers(),
    )
    assert applied.status_code in (200, 201), applied.text
    assert _journal_count(fx_session) == journals_before
    allocation = _allocation_row(fx_session, str(applied.json()["allocation_id"]))
    assert allocation.source_type == "PARTY_CREDIT"
    assert dec(allocation.amount) == Decimal("40.00")
    assert dec(allocation.amount_base) == Decimal("40.00")
    assert dec(allocation.funding_base) == Decimal("40.00")

    assert _rate_rows(fx_session) == 0


def test_gbp_receipts_and_write_off_unchanged_by_slice_four(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
) -> None:
    """Flag-off GBP receipt, credit note and write-off journals as before."""
    assert get_settings().multi_currency_enabled is False
    assert _rate_rows(fx_session) == 0

    w = sales_world(fx_admin_client, fx_session)
    order, shipment = shipped_order(fx_admin_client, w)
    invoice = issue_invoice_ok(
        fx_admin_client, order, [sales_inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    total = dec(invoice["grand_total"])
    assert total == Decimal("60.00")

    receipt = post_receipt_ok(
        fx_admin_client,
        w["customer"]["id"],
        "20.00",
        [receipt_alloc(invoice["id"], "20.00")],
    )
    assert receipt["currency_code"] == GBP
    assert receipt["exchange_rate"] is None
    assert receipt["rate_source"] is None
    assert dec(receipt["amount_base"]) == Decimal("20.00")
    receipt_line = receipt["allocations"][0]
    assert dec(receipt_line["amount_base"]) == Decimal("20.00")
    assert dec(receipt_line["funding_base"]) == Decimal("20.00")
    assert journal_map(platform_engine, str(receipt["journal_entry_id"])) == {
        "1100": (Decimal("20.00"), Decimal("0.00")),
        "1200": (Decimal("0.00"), Decimal("20.00")),
    }

    # A credit note auto-applies to its invoice (Matt's Q1 answer) and
    # freezes its applied/unapplied base twins (D-C8).
    credit_note = issue_credit_note(fx_admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert credit_note.status_code == 201, credit_note.text
    note: dict[str, Any] = credit_note.json()
    applied = dec(note["applied_amount"])
    assert applied == Decimal("12.00")
    fx_session.expire_all()
    note_row = fx_session.get(SalesInvoice, uuid.UUID(str(note["id"])))
    assert note_row is not None
    assert dec(note_row.applied_amount_base) == applied
    assert dec(note_row.unapplied_amount_base) == dec(note_row.unapplied_amount)
    assert journal_map(platform_engine, str(note["journal_entry_id"])) == {
        "4100": (Decimal("10.00"), Decimal("0.00")),
        "2200": (Decimal("2.00"), Decimal("0.00")),
        "1200": (Decimal("0.00"), Decimal("12.00")),
    }

    # Write-off of the remainder: ADR-0022's two lines, amount_base = amount.
    write_off = post_write_off_ok(fx_admin_client, invoice["id"], "28.00")
    assert dec(write_off["amount_base"]) == Decimal("28.00")
    assert journal_map(platform_engine, str(write_off["journal_entry_id"])) == {
        "5620": (Decimal("28.00"), Decimal("0.00")),
        "1200": (Decimal("0.00"), Decimal("28.00")),
    }

    assert _rate_rows(fx_session) == 0


def test_multi_currency_flag_off_rejects_fc_payments_and_allocations(
    fx_admin_client: TestClient,
    fx_session: Session,
    platform_engine: Engine,
) -> None:
    """Section 15 gate: no FC payment, no explicit rate, GBP untouched."""
    assert get_settings().multi_currency_enabled is False
    # Activation is not the gate: every seeded currency is active and the
    # flag still refuses a non-base payment.
    fx_session.execute(update(Currency).values(is_active=True))
    fx_session.commit()
    fx_session.expire_all()
    total_currencies = _count(fx_session, Currency)
    active_currencies = int(
        fx_session.execute(
            select(func.count()).select_from(Currency).where(Currency.is_active.is_(True))
        ).scalar_one()
    )
    assert total_currencies > 0
    assert active_currencies == total_currencies
    assert _rate_rows(fx_session) == 0

    w = invoice_world(fx_admin_client, fx_session)
    supplier_id = w["supplier"]["id"]
    po, grn = received_po(fx_admin_client, w, quantity="5")
    invoice = post_invoice_ok(
        fx_admin_client,
        invoice_payload(
            po,
            "INV-32C-4A-OFF",
            [inv_line(po, grn, quantity="5", unit_cost="12.0000")],
        ),
    )
    total = dec(invoice["grand_total"])
    assert _payment_count(fx_session) == 0

    refused_currency = post_payment(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            str(total),
            allocations=[alloc(invoice["id"], str(total))],
            currency_code=EUR,
        ),
    )
    assert refused_currency.status_code == 422, refused_currency.text
    error = refused_currency.json()["error"]
    assert error["code"] == "multi_currency_disabled"
    assert error["details"]["currency_code"] == EUR
    assert error["details"]["base_currency_code"] == GBP
    # The gate fired before resolution: the details carry the currency
    # codes, never a rate, and no payment row exists.
    assert "rate" not in error["details"]
    assert _payment_count(fx_session) == 0

    refused_rate = post_payment(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            str(total),
            allocations=[alloc(invoice["id"], str(total))],
            exchange_rate="1.250000000000",
            rate_source="MANUAL",
        ),
    )
    assert refused_rate.status_code == 422, refused_rate.text
    assert refused_rate.json()["error"]["code"] == "multi_currency_disabled"
    assert _payment_count(fx_session) == 0

    # Base-currency payments still work while the flag is off, and no base
    # column diverges from its document value.
    ok = post_payment_ok(
        fx_admin_client,
        payment_payload(
            fx_admin_client,
            supplier_id,
            str(total),
            allocations=[alloc(invoice["id"], str(total))],
        ),
    )
    assert ok["currency_code"] == GBP
    assert ok["exchange_rate"] is None
    assert ok["rate_source"] is None
    assert dec(ok["amount_base"]) == total
    line = ok["allocations"][0]
    assert dec(line["amount_base"]) == dec(line["amount"])
    assert dec(line["funding_base"]) == dec(line["amount"])
    assert journal_map(platform_engine, str(ok["journal_entry_id"])) == {
        "2100": (total, Decimal("0.00")),
        "1100": (Decimal("0.00"), total),
    }
    assert _rate_rows(fx_session) == 0
