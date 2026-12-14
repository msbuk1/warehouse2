"""Supplier payment, purchase return and performance tests (feature 12:
P2P-21..24, R2R-26..34, R2R-48, R2R-52..54, R2R-84, X-27).

Covers allocation bounds and derived invoice status, unallocated remainders
held as party credit and applied later (DEC-16/17), reversal reopening,
the CASH closed-period move and the AP cutoff for returns/debit notes,
stock-out + debit-note + PPV posting, cumulative return caps, reversal
restoring stock/AP, derived supplier performance, the feature-11 void
guard against live allocations, and permissions.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import AccountingPeriod, JournalEntry
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.purchasing.orders.models import PurchaseOrderLine
from app.tests.identity.conftest import sign_in
from app.tests.masterdata_helpers import create_supplier, idempotency_headers
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    journal_dates,
    journal_map,
    post_invoice_ok,
    received_po,
    void_invoice,
)
from app.tests.purchasing.test_purchase_orders import PASSWORD, dec
from app.tests.purchasing.test_receiving import (
    confirmed_po,
    on_hand,
    payload_for,
    post_receipt_ok,
    receipt_line,
)


def payment_method_id(client: TestClient) -> str:
    response = client.get("/api/v1/payment-methods")
    assert response.status_code == 200, response.text
    for row in response.json()["data"]:
        if row["code"] == "BACS":
            return str(row["id"])
    raise AssertionError("BACS payment method not seeded")


def recorded_invoice(
    client: TestClient,
    w: dict[str, Any],
    *,
    reference: str,
    quantity: str = "5",
    unit_cost: str = "10.0000",
    invoice_unit_cost: str | None = None,
    receive_quantity: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Received PO + recorded invoice; returns (po, grn, invoice).

    ``unit_cost`` is the PO/receipt cost; ``invoice_unit_cost`` defaults to
    it and may differ to exercise price variance / PPV.
    """

    po, grn = received_po(
        client, w, quantity=quantity, unit_cost=unit_cost, receive_quantity=receive_quantity
    )
    invoice = post_invoice_ok(
        client,
        invoice_payload(
            po,
            reference,
            [
                inv_line(
                    po,
                    grn,
                    quantity=receive_quantity or quantity,
                    unit_cost=invoice_unit_cost or unit_cost,
                )
            ],
        ),
    )
    return po, grn, invoice


def payment_payload(
    client: TestClient,
    supplier_id: str,
    amount: str,
    allocations: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "supplier_id": supplier_id,
        "payment_method_id": payment_method_id(client),
        "amount": amount,
    }
    if allocations is not None:
        payload["allocations"] = allocations
    payload.update(overrides)
    return payload


def post_payment(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/payments", json=payload, headers=idempotency_headers())


def post_payment_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_payment(client, payload)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def alloc(invoice_id: str, amount: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {"purchase_invoice_id": invoice_id, "amount": amount}
    payload.update(overrides)
    return payload


def reverse_payment(client: TestClient, payment_id: str) -> Any:
    return client.post(
        f"/api/v1/payments/{payment_id}/reverse", json={}, headers=idempotency_headers()
    )


def invoice_status(client: TestClient, invoice_id: str) -> str:
    response = client.get(f"/api/v1/purchase-invoices/{invoice_id}")
    assert response.status_code == 200, response.text
    return str(response.json()["status"])


def open_credits(client: TestClient, supplier_id: str) -> list[dict[str, Any]]:
    response = client.get(
        "/api/v1/party-credits", params={"supplier_id": supplier_id, "status": "OPEN"}
    )
    assert response.status_code == 200, response.text
    return list(response.json()["data"])


def return_payload(
    grn: dict[str, Any],
    invoice: dict[str, Any],
    *,
    quantity: str,
    line_index: int = 0,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "lines": [
            {
                "goods_receipt_line_id": grn["lines"][line_index]["id"],
                "purchase_invoice_line_id": invoice["lines"][line_index]["id"],
                "quantity": quantity,
            }
        ]
    }
    payload.update(overrides)
    return payload


def post_return(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/purchase-returns", json=payload, headers=idempotency_headers())


def post_return_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_return(client, payload)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def reverse_return(client: TestClient, return_id: str) -> Any:
    return client.post(
        f"/api/v1/purchase-returns/{return_id}/reverse",
        json={},
        headers=idempotency_headers(),
    )


# ---------------------------------------------------------------------------
# P2P-21 allocation and partial/full status
# ---------------------------------------------------------------------------


def test_P2P_21_payment_allocates_to_multiple_invoices(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po1, _grn1, inv1 = recorded_invoice(admin_client, w, reference="PAY-MULTI-1", quantity="2")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-MULTI-2", quantity="3")
    assert dec(inv1["grand_total"]) == Decimal("24.00")
    assert dec(inv2["grand_total"]) == Decimal("36.00")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(inv1["id"], "24.00"), alloc(inv2["id"], "36.00")],
        ),
    )
    assert body["status"] == "POSTED"
    assert body["payment_type"] == "PAYMENT"
    assert body["party_type"] == "SUPPLIER"
    assert dec(body["allocated_amount"]) == Decimal("60.00")
    assert dec(body["unallocated_amount"]) == Decimal("0.00")
    assert len(body["allocations"]) == 2
    assert invoice_status(admin_client, inv1["id"]) == "PAID"
    assert invoice_status(admin_client, inv2["id"]) == "PAID"
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2100"] == (Decimal("60.00"), Decimal("0.00"))  # Dr AP
    assert lines["1100"] == (Decimal("0.00"), Decimal("60.00"))  # Cr Bank


def test_P2P_21_partial_payment_sets_partially_paid(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-PART-1")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "25.00", allocations=[alloc(inv["id"], "25.00")]
        ),
    )
    assert body["status"] == "POSTED"
    assert invoice_status(admin_client, inv["id"]) == "PARTIALLY_PAID"


def test_multiple_payments_accumulate_on_one_invoice(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-ACC-1")
    for amount in ("20.00", "20.00"):
        post_payment_ok(
            admin_client,
            payment_payload(
                admin_client, w["supplier"]["id"], amount, allocations=[alloc(inv["id"], amount)]
            ),
        )
        assert invoice_status(admin_client, inv["id"]) == "PARTIALLY_PAID"
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "20.00", allocations=[alloc(inv["id"], "20.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PAID"


# ---------------------------------------------------------------------------
# P2P-22 bound and prepayment flag
# ---------------------------------------------------------------------------


def test_P2P_22_payment_cannot_exceed_open_ap_without_credit(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-P22-1")
    response = post_payment(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "100.00",
            allocations=[alloc(inv["id"], "60.00")],
        ),
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "payment_exceeds_open_ap_without_credit"
    # The same payment with the explicit prepayment flag posts; the excess
    # is held as supplier credit on account.
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "100.00",
            allocations=[alloc(inv["id"], "60.00")],
            is_prepayment=True,
        ),
    )
    assert body["is_prepayment"] is True
    assert dec(body["unallocated_amount"]) == Decimal("40.00")
    assert body["party_credit_id"] is not None
    assert invoice_status(admin_client, inv["id"]) == "PAID"
    credits = open_credits(admin_client, w["supplier"]["id"])
    assert len(credits) == 1
    assert dec(credits[0]["remaining_amount"]) == Decimal("40.00")


# ---------------------------------------------------------------------------
# R2R-27 / R2R-34 credits on account (DEC-16/17)
# ---------------------------------------------------------------------------


def test_R2R_27_unallocated_payment_becomes_supplier_credit(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R27-1")
    # A second open invoice keeps the 80.00 payment inside the P2P-22 bound
    # (open AP 60 + 24) while only 60.00 is allocated.
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-R27-2", quantity="2")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "80.00", allocations=[alloc(inv["id"], "60.00")]
        ),
    )
    assert invoice_status(admin_client, inv2["id"]) == "RECORDED"
    assert dec(body["unallocated_amount"]) == Decimal("20.00")
    assert body["party_credit_id"] is not None
    credits = open_credits(admin_client, w["supplier"]["id"])
    assert len(credits) == 1
    assert credits[0]["id"] == body["party_credit_id"]
    assert dec(credits[0]["amount"]) == Decimal("20.00")
    assert dec(credits[0]["remaining_amount"]) == Decimal("20.00")
    assert credits[0]["party_type"] == "SUPPLIER"


def test_R2R_34_credit_is_not_expense_until_applied(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po1, _grn1, inv1 = recorded_invoice(admin_client, w, reference="PAY-R34-1")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-R34-2", quantity="2")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "80.00", allocations=[alloc(inv1["id"], "60.00")]
        ),
    )
    # The payment journal touches only AP and Bank: the 20.00 remainder is
    # credit on account inside AP, never expense or income.
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert set(lines) == {"2100", "1100"}
    credits = open_credits(admin_client, w["supplier"]["id"])
    assert len(credits) == 1
    # DEC-17: the second invoice is untouched until the credit is applied
    # to it explicitly.
    assert invoice_status(admin_client, inv2["id"]) == "RECORDED"
    performance = admin_client.get(f"/api/v1/suppliers/{w['supplier']['id']}/performance")
    assert performance.status_code == 200, performance.text
    assert dec(performance.json()["credit_on_account"]) == Decimal("20.00")


def test_apply_stored_credit_to_later_invoice_settles_it(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po1, _grn1, inv1 = recorded_invoice(admin_client, w, reference="PAY-APP-1")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-APP-2", quantity="2")
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "80.00", allocations=[alloc(inv1["id"], "60.00")]
        ),
    )
    credit = open_credits(admin_client, w["supplier"]["id"])[0]
    # Applying more than the credit holds is rejected.
    too_much = admin_client.post(
        f"/api/v1/party-credits/{credit['id']}/apply",
        json={"purchase_invoice_id": inv2["id"], "amount": "24.00"},
        headers=idempotency_headers(),
    )
    assert too_much.status_code == 422, too_much.text
    assert too_much.json()["error"]["details"]["reason"] == "amount_exceeds_credit"
    applied = admin_client.post(
        f"/api/v1/party-credits/{credit['id']}/apply",
        json={"purchase_invoice_id": inv2["id"], "amount": "20.00"},
        headers=idempotency_headers(),
    )
    assert applied.status_code == 200, applied.text
    applied_body = applied.json()
    assert dec(applied_body["remaining_amount"]) == Decimal("0.00")
    assert applied_body["status"] == "EXHAUSTED"
    assert applied_body["invoice_status"] == "PARTIALLY_PAID"
    assert dec(applied_body["invoice_open_balance"]) == Decimal("4.00")
    assert invoice_status(admin_client, inv2["id"]) == "PARTIALLY_PAID"
    assert open_credits(admin_client, w["supplier"]["id"]) == []


def test_credit_sourced_allocation_inside_payment_post(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po1, _grn1, inv1 = recorded_invoice(admin_client, w, reference="PAY-CSRC-1")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-CSRC-2", quantity="3")
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "80.00", allocations=[alloc(inv1["id"], "60.00")]
        ),
    )
    credit = open_credits(admin_client, w["supplier"]["id"])[0]
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "16.00",
            allocations=[
                alloc(inv2["id"], "16.00"),
                alloc(inv2["id"], "20.00", party_credit_id=credit["id"]),
            ],
        ),
    )
    assert invoice_status(admin_client, inv2["id"]) == "PAID"
    sources = {row["source_type"] for row in body["allocations"]}
    assert sources == {"CASH", "PARTY_CREDIT"}
    # Only the cash portion posts a journal; the credit portion already
    # posted Dr AP at its origin payment.
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2100"] == (Decimal("16.00"), Decimal("0.00"))
    assert lines["1100"] == (Decimal("0.00"), Decimal("16.00"))
    assert open_credits(admin_client, w["supplier"]["id"]) == []


# ---------------------------------------------------------------------------
# R2R-31 bounds, R2R-32 derived status, R2R-33 reversal
# ---------------------------------------------------------------------------


def test_R2R_31_allocation_sums_are_bounded(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R31-1", quantity="10")
    assert dec(inv["grand_total"]) == Decimal("120.00")
    # Allocations above the payment amount (but within the open balance).
    over_payment = post_payment(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "50.00", allocations=[alloc(inv["id"], "70.00")]
        ),
    )
    assert over_payment.status_code == 422, over_payment.text
    assert over_payment.json()["error"]["details"]["reason"] == "allocations_exceed_payment_amount"
    # Allocations above the open invoice balance.
    over_balance = post_payment(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "130.00", allocations=[alloc(inv["id"], "130.00")]
        ),
    )
    assert over_balance.status_code == 422, over_balance.text
    assert over_balance.json()["error"]["details"]["reason"] == "allocation_exceeds_open_balance"
    assert invoice_status(admin_client, inv["id"]) == "RECORDED"


def test_R2R_32_invoice_status_is_derived_from_allocations(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R32-1")
    first = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "35.00", allocations=[alloc(inv["id"], "35.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PARTIALLY_PAID"
    second = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "25.00", allocations=[alloc(inv["id"], "25.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PAID"
    reversed_second = reverse_payment(admin_client, second["id"])
    assert reversed_second.status_code == 200, reversed_second.text
    assert invoice_status(admin_client, inv["id"]) == "PARTIALLY_PAID"
    reversed_first = reverse_payment(admin_client, first["id"])
    assert reversed_first.status_code == 200, reversed_first.text
    assert invoice_status(admin_client, inv["id"]) == "RECORDED"


def test_R2R_33_payment_reversal_reopens_invoice(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R33-1")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "60.00", allocations=[alloc(inv["id"], "60.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PAID"
    reversed_response = reverse_payment(admin_client, body["id"])
    assert reversed_response.status_code == 200, reversed_response.text
    reversed_body = reversed_response.json()
    assert reversed_body["status"] == "REVERSED"
    assert reversed_body["reversal_journal_entry_id"] is not None
    assert invoice_status(admin_client, inv["id"]) == "RECORDED"
    # Allocations stay visible as REVERSED; the original journal is reversed
    # and the mirror posts Cr AP / Dr Bank.
    assert reversed_body["allocations"][0]["status"] == "REVERSED"
    with Session(platform_engine) as session:
        original = session.get(JournalEntry, uuid.UUID(body["journal_entry_id"]))
        assert original is not None and original.status == "REVERSED"
    mirror = journal_map(platform_engine, reversed_body["reversal_journal_entry_id"])
    assert mirror["2100"] == (Decimal("0.00"), Decimal("60.00"))
    assert mirror["1100"] == (Decimal("60.00"), Decimal("0.00"))
    # A second reversal is a conflict.
    again = reverse_payment(admin_client, body["id"])
    assert again.status_code == 409, again.text


def test_payment_reversal_restores_applied_credit(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po1, _grn1, inv1 = recorded_invoice(admin_client, w, reference="PAY-RC-1")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-RC-2", quantity="3")
    origin = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "80.00", allocations=[alloc(inv1["id"], "60.00")]
        ),
    )
    credit = open_credits(admin_client, w["supplier"]["id"])[0]
    applied = admin_client.post(
        f"/api/v1/party-credits/{credit['id']}/apply",
        json={"purchase_invoice_id": inv2["id"], "amount": "20.00"},
        headers=idempotency_headers(),
    )
    assert applied.status_code == 200, applied.text
    assert invoice_status(admin_client, inv2["id"]) == "PARTIALLY_PAID"
    # Reversing the origin payment reverses the credit it created and the
    # allocation drawn on it; both invoices reopen.
    reversed_response = reverse_payment(admin_client, origin["id"])
    assert reversed_response.status_code == 200, reversed_response.text
    assert invoice_status(admin_client, inv1["id"]) == "RECORDED"
    assert invoice_status(admin_client, inv2["id"]) == "RECORDED"
    assert open_credits(admin_client, w["supplier"]["id"]) == []
    credits = admin_client.get("/api/v1/party-credits", params={"supplier_id": w["supplier"]["id"]})
    assert credits.status_code == 200
    assert credits.json()["data"][0]["status"] == "REVERSED"


def test_allocation_to_paid_or_void_invoice_rejected(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-BAD-1")
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "60.00", allocations=[alloc(inv["id"], "60.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PAID"
    to_paid = post_payment(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "10.00", allocations=[alloc(inv["id"], "10.00")]
        ),
    )
    assert to_paid.status_code == 422, to_paid.text
    assert to_paid.json()["error"]["details"]["reason"] == "allocation_exceeds_open_balance"

    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PAY-BAD-2")
    assert void_invoice(admin_client, inv2["id"]).status_code == 200
    to_void = post_payment(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "10.00", allocations=[alloc(inv2["id"], "10.00")]
        ),
    )
    assert to_void.status_code == 409, to_void.text
    assert to_void.json()["error"]["details"]["reason"] == "invoice_void"


def test_void_blocked_with_live_allocations_then_allowed_after_reversal(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-VOID-1")
    payment = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "10.00", allocations=[alloc(inv["id"], "10.00")]
        ),
    )
    assert invoice_status(admin_client, inv["id"]) == "PARTIALLY_PAID"
    blocked = void_invoice(admin_client, inv["id"])
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["details"]["reason"] == "invoice_has_live_allocations"
    assert reverse_payment(admin_client, payment["id"]).status_code == 200
    assert invoice_status(admin_client, inv["id"]) == "RECORDED"
    assert void_invoice(admin_client, inv["id"]).status_code == 200


# ---------------------------------------------------------------------------
# R2R-53 cash dates and periods
# ---------------------------------------------------------------------------


def test_R2R_53_payment_posts_while_period_is_open(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R53-1")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(inv["id"], "60.00")],
            document_date=date.today().isoformat(),
        ),
    )
    assert body["is_late"] is False
    assert body["document_date"] == date.today().isoformat()
    assert body["accounting_date"] == body["document_date"]
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == date.today()
    assert accounting_date == date.today()


def _closed_period_world(
    client: TestClient, session: Session, engine: Engine, document_date: date
) -> dict[str, Any]:
    """Fiscal year covering today and 40 days ago, with the old period closed."""

    FiscalCalendarService(session).generate_fiscal_year(
        actor="system", today=date.today() - timedelta(days=40)
    )
    session.commit()
    with Session(engine) as direct:
        period = direct.execute(
            select(AccountingPeriod).where(
                AccountingPeriod.start_date <= document_date,
                AccountingPeriod.end_date >= document_date,
            )
        ).scalar_one()
        period.status = "CLOSED"
        direct.commit()
    return invoice_world(client, session)


def test_R2R_53_payment_after_period_close_posts_in_current_period_and_keeps_bank_date(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    document_date = date.today() - timedelta(days=40)
    w = _closed_period_world(admin_client, po_session, platform_engine, document_date)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-R53-2")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "60.00",
            allocations=[alloc(inv["id"], "60.00")],
            document_date=document_date.isoformat(),
        ),
    )
    assert body["document_date"] == document_date.isoformat()
    assert body["accounting_date"] == date.today().isoformat()
    assert body["is_late"] is True
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == document_date
    assert accounting_date == date.today()


# ---------------------------------------------------------------------------
# P2P-23 / R2R-48 / X-27 purchase returns
# ---------------------------------------------------------------------------


def test_P2P_23_purchase_return_reduces_stock_and_ap(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn, inv = recorded_invoice(admin_client, w, reference="RET-P23-1")
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("5")
    body = post_return_ok(admin_client, return_payload(grn, inv, quantity="2"))
    assert body["status"] == "POSTED"
    assert body["is_late"] is False
    assert body["document_number"].startswith("PRT-")
    assert dec(body["grand_total"]) == Decimal("24.00")
    assert dec(body["ppv_total"]) == Decimal("0.00")
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("3")
    debit = body["debit_note"]
    assert debit is not None
    assert debit["document_number"].startswith("DBN-")
    assert dec(debit["grand_total"]) == Decimal("24.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2100"] == (Decimal("24.00"), Decimal("0.00"))  # Dr AP gross
    assert lines["1300"] == (Decimal("0.00"), Decimal("20.00"))  # Cr Inventory @ receipt
    assert lines["2300"] == (Decimal("0.00"), Decimal("4.00"))  # Cr VAT Input
    assert body["stock_document_id"] is not None
    _ = po


def test_R2R_48_purchase_return_difference_posts_to_ppv(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    # Receipt cost 10.0000, invoiced at 12.0000: returning 2 must credit
    # PPV by (12-10) x 2 = 4.00 (R2R-48).
    _po, grn, inv = recorded_invoice(
        admin_client, w, reference="RET-R48-1", invoice_unit_cost="12.0000"
    )
    body = post_return_ok(admin_client, return_payload(grn, inv, quantity="2"))
    line = body["lines"][0]
    assert dec(line["invoice_unit_cost"]) == Decimal("12.0000")
    assert dec(line["receipt_unit_cost"]) == Decimal("10.0000")
    assert dec(line["price_variance_amount"]) == Decimal("4.00")
    assert dec(body["ppv_total"]) == Decimal("4.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2100"] == (Decimal("28.80"), Decimal("0.00"))  # Dr AP 24 + VAT 4.80
    assert lines["1300"] == (Decimal("0.00"), Decimal("20.00"))  # Cr Inventory @ receipt
    assert lines["2300"] == (Decimal("0.00"), Decimal("4.80"))  # Cr VAT Input
    assert lines["5150"] == (Decimal("0.00"), Decimal("4.00"))  # Cr PPV difference


def test_R2R_48_ppv_debits_when_invoice_below_receipt_cost(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(
        admin_client, w, reference="RET-R48-2", invoice_unit_cost="8.0000"
    )
    body = post_return_ok(admin_client, return_payload(grn, inv, quantity="2"))
    assert dec(body["ppv_total"]) == Decimal("-4.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["5150"] == (Decimal("4.00"), Decimal("0.00"))  # Dr PPV


def test_X_27_return_line_references_original_line(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-X27-1")
    body = post_return_ok(admin_client, return_payload(grn, inv, quantity="1"))
    line = body["lines"][0]
    assert line["goods_receipt_line_id"] == grn["lines"][0]["id"]
    assert line["purchase_invoice_line_id"] == inv["lines"][0]["id"]
    assert line["purchase_order_line_id"] == _po["lines"][0]["id"]
    debit_line = body["debit_note"]["lines"][0]
    assert debit_line["goods_receipt_line_id"] == grn["lines"][0]["id"]
    assert debit_line["purchase_invoice_line_id"] == inv["lines"][0]["id"]
    # A receipt line from another purchase order cannot pair with this
    # invoice line (child must belong to the source header lineage).
    _po2, grn2, _inv2 = recorded_invoice(admin_client, w, reference="RET-X27-2")
    mismatched = post_return(
        admin_client,
        {
            "lines": [
                {
                    "goods_receipt_line_id": grn2["lines"][0]["id"],
                    "purchase_invoice_line_id": inv["lines"][0]["id"],
                    "quantity": "1",
                }
            ]
        },
    )
    assert mismatched.status_code == 422, mismatched.text


def test_return_cumulative_cap_across_two_returns(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-CAP-1")
    post_return_ok(admin_client, return_payload(grn, inv, quantity="3"))
    over = post_return(admin_client, return_payload(grn, inv, quantity="3"))
    assert over.status_code == 422, over.text
    assert over.json()["error"]["details"]["reason"] == "return_above_received"
    post_return_ok(admin_client, return_payload(grn, inv, quantity="2"))


def test_purchase_return_reversal_restores_stock_and_ap(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-REV-1")
    body = post_return_ok(admin_client, return_payload(grn, inv, quantity="2"))
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("3")
    reversed_response = reverse_return(admin_client, body["id"])
    assert reversed_response.status_code == 200, reversed_response.text
    reversed_body = reversed_response.json()
    assert reversed_body["status"] == "REVERSED"
    assert reversed_body["debit_note"]["status"] == "REVERSED"
    assert reversed_body["reversal_journal_entry_id"] is not None
    assert reversed_body["reversal_stock_document_id"] is not None
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("5")
    mirror = journal_map(platform_engine, reversed_body["reversal_journal_entry_id"])
    assert mirror["2100"] == (Decimal("0.00"), Decimal("24.00"))  # Cr AP back
    assert mirror["1300"] == (Decimal("20.00"), Decimal("0.00"))  # Dr Inventory back
    # The reversed return no longer counts against the cumulative cap.
    post_return_ok(admin_client, return_payload(grn, inv, quantity="5"))
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("0")


# ---------------------------------------------------------------------------
# R2R-52 / R2R-54 AP cutoff for returns and debit notes
# ---------------------------------------------------------------------------


def _late_return_world(client: TestClient, session: Session) -> dict[str, Any]:
    FiscalCalendarService(session).generate_fiscal_year(
        actor="system", today=date.today() - timedelta(days=40)
    )
    session.commit()
    return invoice_world(client, session)


def test_R2R_52_purchase_return_uses_ap_cutoff(
    admin_client: TestClient, po_session: Session
) -> None:
    w = _late_return_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-R52-1")
    document_date = date.today() - timedelta(days=40)
    body = post_return_ok(
        admin_client,
        return_payload(grn, inv, quantity="1", document_date=document_date.isoformat()),
    )
    assert body["document_date"] == document_date.isoformat()
    assert body["accounting_date"] == date.today().isoformat()
    assert body["is_late"] is True


def test_R2R_54_debit_note_keeps_document_date(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = _late_return_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-R54-1")
    document_date = date.today() - timedelta(days=40)
    body = post_return_ok(
        admin_client,
        return_payload(grn, inv, quantity="1", document_date=document_date.isoformat()),
    )
    debit = body["debit_note"]
    assert debit["document_date"] == document_date.isoformat()
    assert debit["accounting_date"] == date.today().isoformat()
    assert debit["is_late"] is True
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == document_date
    assert accounting_date == date.today()


def test_purchase_return_late_flag_false_within_ap_window(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="RET-LATE-1")
    body = post_return_ok(
        admin_client,
        return_payload(grn, inv, quantity="1", document_date=date.today().isoformat()),
    )
    assert body["is_late"] is False
    assert body["accounting_date"] == body["document_date"]
    assert body["debit_note"]["is_late"] is False


# ---------------------------------------------------------------------------
# P2P-24 supplier performance (derived, read-only)
# ---------------------------------------------------------------------------


def test_P2P_24_supplier_performance_is_derived(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(
        admin_client, w, reference="PERF-1", invoice_unit_cost="12.0000"
    )
    post_return_ok(admin_client, return_payload(grn, inv, quantity="1"))
    response = admin_client.get(f"/api/v1/suppliers/{w['supplier']['id']}/performance")
    assert response.status_code == 200, response.text
    body = response.json()
    assert dec(body["ordered_quantity"]) == Decimal("5")
    assert dec(body["received_quantity"]) == Decimal("5")
    assert dec(body["fill_rate"]) == Decimal("1")
    assert dec(body["price_variance_amount"]) == Decimal("10.00")
    assert body["price_variance_lines"] == 1
    assert dec(body["invoiced_quantity"]) == Decimal("5")
    assert dec(body["returned_quantity"]) == Decimal("1")
    assert dec(body["return_rate"]) == Decimal("0.2")
    # The helper PO carries a future expected date: the receipt is on time.
    assert dec(body["on_time_rate"]) == Decimal("1")
    assert body["on_time_receipt_lines"] == 1
    assert body["receipt_lines_with_expected_date"] == 1


def test_supplier_performance_on_time_delivery(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)

    def _receive_with_expected(*, expected: date) -> None:
        po = confirmed_po(admin_client, w, quantity="5")
        with Session(platform_engine) as session:
            line = session.get(PurchaseOrderLine, uuid.UUID(po["lines"][0]["id"]))
            assert line is not None
            line.expected_date = expected
            session.commit()
        post_receipt_ok(
            admin_client,
            payload_for(po, [receipt_line(po, location_id=w["location"]["id"])]),
        )

    _receive_with_expected(expected=date.today())  # received today: on time
    _receive_with_expected(expected=date.today() - timedelta(days=1))  # late
    response = admin_client.get(f"/api/v1/suppliers/{w['supplier']['id']}/performance")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["receipt_lines_with_expected_date"] == 2
    assert body["on_time_receipt_lines"] == 1
    assert dec(body["on_time_rate"]) == Decimal("0.5")


def test_supplier_performance_no_history_and_missing_supplier(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    _ = w
    supplier = create_supplier(admin_client, code="SUP-NOHIST", name="No History Ltd")
    response = admin_client.get(f"/api/v1/suppliers/{supplier['id']}/performance")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["on_time_rate"] is None
    assert body["fill_rate"] is None
    assert body["return_rate"] is None
    assert dec(body["ordered_quantity"]) == Decimal("0")
    assert dec(body["received_quantity"]) == Decimal("0")
    assert dec(body["price_variance_amount"]) == Decimal("0.00")
    assert dec(body["credit_on_account"]) == Decimal("0.00")
    missing = admin_client.get(f"/api/v1/suppliers/{uuid.uuid4()}/performance")
    assert missing.status_code == 404


# ---------------------------------------------------------------------------
# Immutability (405), permissions, listing
# ---------------------------------------------------------------------------


def test_payment_immutable_no_edit_or_delete(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    _po, _grn, inv = recorded_invoice(admin_client, w, reference="PAY-IMM-1")
    body = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "60.00", allocations=[alloc(inv["id"], "60.00")]
        ),
    )
    assert admin_client.delete(f"/api/v1/payments/{body['id']}").status_code == 405
    assert (
        admin_client.patch(
            f"/api/v1/payments/{body['id']}", json={}, headers=idempotency_headers()
        ).status_code
        == 405
    )
    fetched = admin_client.get(f"/api/v1/payments/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.headers.get("ETag") == f'"{fetched.json()["version"]}"'


def test_payment_return_and_performance_permissions_denied(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    from app.tests.identity.conftest import create_user

    w = invoice_world(admin_client, po_session)
    method_id = payment_method_id(admin_client)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="PAY-PERM-1")
    payment = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client, w["supplier"]["id"], "60.00", allocations=[alloc(inv["id"], "60.00")]
        ),
    )
    create_user(
        po_session,
        login="payviewer12",
        password=PASSWORD,
        permission_codes=["purchasing:payment:view"],
    )
    create_user(
        po_session,
        login="paycreator12",
        password=PASSWORD,
        permission_codes=[
            "purchasing:payment:view",
            "purchasing:payment:create",
            "purchasing:return:view",
            "purchasing:return:create",
        ],
    )
    create_user(
        po_session,
        login="paynoperm12",
        password=PASSWORD,
        permission_codes=["dashboard:view"],
    )

    sign_in(admin_client, platform_engine, "payviewer12", PASSWORD)
    assert admin_client.get("/api/v1/payments").status_code == 200
    denied_create = admin_client.post(
        "/api/v1/payments",
        json={
            "supplier_id": w["supplier"]["id"],
            "payment_method_id": method_id,
            "amount": "1.00",
            "is_prepayment": True,
        },
        headers=idempotency_headers(),
    )
    assert denied_create.status_code == 403
    assert reverse_payment(admin_client, payment["id"]).status_code == 403
    assert admin_client.get("/api/v1/purchase-returns").status_code == 403
    assert (
        admin_client.get(f"/api/v1/suppliers/{w['supplier']['id']}/performance").status_code == 403
    )

    sign_in(admin_client, platform_engine, "paycreator12", PASSWORD)
    # Reverse needs its own scope; returns view works for the creator.
    assert reverse_payment(admin_client, payment["id"]).status_code == 403
    assert admin_client.get("/api/v1/purchase-returns").status_code == 200
    assert (
        admin_client.post(
            "/api/v1/purchase-returns",
            json=return_payload(grn, inv, quantity="1"),
            headers=idempotency_headers(),
        ).status_code
        == 201
    )

    sign_in(admin_client, platform_engine, "paynoperm12", PASSWORD)
    assert admin_client.get("/api/v1/payments").status_code == 403
    assert admin_client.get("/api/v1/party-credits").status_code == 403
    assert admin_client.get("/api/v1/purchase-returns").status_code == 403


def test_payment_and_return_list_filters(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    _po, grn, inv = recorded_invoice(admin_client, w, reference="PAY-LIST-1")
    paid = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "80.00",
            allocations=[alloc(inv["id"], "60.00")],
            is_prepayment=True,
        ),
    )
    post_return_ok(admin_client, return_payload(grn, inv, quantity="1"))

    by_supplier = admin_client.get("/api/v1/payments", params={"supplier_id": w["supplier"]["id"]})
    assert by_supplier.status_code == 200, by_supplier.text
    assert len(by_supplier.json()["data"]) == 1
    by_status = admin_client.get("/api/v1/payments", params={"status": "POSTED"})
    assert len(by_status.json()["data"]) == 1
    by_search = admin_client.get("/api/v1/payments", params={"search": paid["document_number"]})
    assert len(by_search.json()["data"]) == 1
    by_filter = admin_client.get("/api/v1/payments", params={"filter": "status:POSTED"})
    assert len(by_filter.json()["data"]) == 1
    assert admin_client.get("/api/v1/payments", params={"status": "NOPE"}).status_code == 422

    credits = admin_client.get(
        "/api/v1/party-credits", params={"supplier_id": w["supplier"]["id"], "status": "OPEN"}
    )
    assert credits.status_code == 200
    assert len(credits.json()["data"]) == 1

    returns = admin_client.get(
        "/api/v1/purchase-returns", params={"supplier_id": w["supplier"]["id"]}
    )
    assert returns.status_code == 200, returns.text
    assert len(returns.json()["data"]) == 1
    assert returns.json()["data"][0]["debit_note_number"] is not None
    returns_late = admin_client.get("/api/v1/purchase-returns", params={"is_late": False})
    assert len(returns_late.json()["data"]) == 1
    detail = admin_client.get(f"/api/v1/purchase-returns/{returns.json()['data'][0]['id']}")
    assert detail.status_code == 200
    assert detail.json()["debit_note"]["document_number"] is not None
