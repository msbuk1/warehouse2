"""Payment run tests (feature 24 chunk 1: R2R-66/67 foundation, ADR-0017).

Covers proposal selection at the run-date boundary, inactive-supplier and
missing-bank-details exceptions, DN/credit/cash netting splits (two debit
notes on one invoice, one credit spanning two invoices), the never-negative
rule, reasoned adjustments, debit-note allocation bounds through the
feature-12 write path, the purchase-return reversal guard, the aged-AP
unapplied-remainder component, source stamping, permissions and cancel
states. Confirmation and BACS output are chunk 2.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, UnprocessableError
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.payments.services import AllocationInput, PaymentService
from app.domains.identity.policy import ROLE_PERMISSION_BUNDLES
from app.domains.partners.models import Supplier
from app.domains.platform.models import AuditEvent
from app.domains.purchasing.invoices.models import PurchaseInvoice
from app.domains.purchasing.returns.models import DebitNote
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_payments_returns import (
    alloc,
    invoice_status,
    open_credits,
    payment_method_id,
    payment_payload,
    post_payment_ok,
    post_return_ok,
    recorded_invoice,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import invoice_world
from app.tests.purchasing.test_purchase_orders import PASSWORD, dec

AP_URL = "/api/v1/reports/financial/aged-payables"

# The tests below read the clock where they use it. A module-level
# ``TODAY = date.today()`` is captured when the worker imports this module —
# during collection — and goes stale for a suite run that crosses midnight,
# so the run date the test proposes no longer matches the date the
# application stamps on the invoices it just posted (issue 202).


# -- helpers -------------------------------------------------------------------


def _bank_id(client: TestClient) -> str:
    response = client.get("/api/v1/bank-accounts")
    assert response.status_code == 200, response.text
    for row in response.json()["data"]:
        if row["name"] == "Main Bank Account":
            return str(row["id"])
    raise AssertionError("seeded Main Bank Account not found")


def _set_bank_details(
    client: TestClient, supplier_id: str, *, sort_code: str | None = "60-83-71"
) -> None:
    payload: dict[str, Any] = {
        "account_name": "Alpha Supplies Ltd",
        "account_number": "12345678",
    }
    if sort_code is not None:
        payload["sort_code"] = sort_code
    response = client.patch(
        f"/api/v1/suppliers/{supplier_id}/bank-details",
        json=payload,
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text


def _propose(
    client: TestClient,
    bank_id: str,
    *,
    run_date: date | None = None,
    supplier_id: str | None = None,
) -> Any:
    # Read here, not at import: the server checks the run date against its
    # own clock, so the test has to propose the date the server has now.
    effective_run_date = run_date if run_date is not None else date.today()
    payload: dict[str, Any] = {
        "bank_account_id": bank_id,
        "run_date": effective_run_date.isoformat(),
    }
    if supplier_id is not None:
        payload["supplier_id"] = supplier_id
    return client.post("/api/v1/payment-runs", json=payload, headers=idempotency_headers())


def _propose_ok(
    client: TestClient,
    bank_id: str,
    *,
    run_date: date | None = None,
    supplier_id: str | None = None,
) -> dict[str, Any]:
    response = _propose(client, bank_id, run_date=run_date, supplier_id=supplier_id)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _restamp_invoice(
    session: Session,
    invoice_id: str,
    *,
    document_date: date | None = None,
    due_date: date | None = None,
    currency_code: str | None = None,
) -> None:
    row = session.get(PurchaseInvoice, uuid.UUID(invoice_id))
    assert row is not None
    if document_date is not None:
        row.document_date = document_date
    if due_date is not None:
        row.due_date = due_date
    if currency_code is not None:
        row.currency_code = currency_code
    session.commit()


def _lines_by_invoice(run: dict[str, Any]) -> dict[str, dict[str, Any]]:
    lines: dict[str, dict[str, Any]] = {}
    for supplier_row in run["suppliers"]:
        for line in supplier_row["lines"]:
            lines[line["purchase_invoice_id"]] = line
    return lines


def _exceptions(run: dict[str, Any], exception_type: str) -> list[dict[str, Any]]:
    return [row for row in run["exceptions"] if row["exception_type"] == exception_type]


def _debit_notes_for(session: Session, invoice_id: str) -> list[DebitNote]:
    session.expire_all()
    return list(
        session.execute(
            select(DebitNote)
            .where(DebitNote.purchase_invoice_id == uuid.UUID(invoice_id))
            .order_by(DebitNote.document_number)
        )
        .scalars()
        .all()
    )


# ---------------------------------------------------------------------------
# R2R-66 selection
# ---------------------------------------------------------------------------


def test_R2R_66_run_selects_invoices_due_on_or_before_run_date(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, due_today = recorded_invoice(admin_client, w, reference="PR66-DUE")
    _po, _grn, future_due = recorded_invoice(admin_client, w, reference="PR66-LATE")
    _restamp_invoice(ledger_session, future_due["id"], due_date=date.today() + timedelta(days=5))
    _po, _grn, future_doc = recorded_invoice(admin_client, w, reference="PR66-FDOC")
    _restamp_invoice(
        ledger_session,
        future_doc["id"],
        document_date=date.today() + timedelta(days=2),
        due_date=date.today() + timedelta(days=2),
    )
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    assert run["document_number"].startswith("PRUN-")
    assert len(run["document_number"]) <= 18
    # Boundary: due == run_date is selected; future due and future document
    # dates are excluded silently (no exception rows for either).
    assert set(_lines_by_invoice(run)) == {due_today["id"]}
    assert _exceptions(run, "MISSING_DUE_DATE") == []
    assert all(
        row["purchase_invoice_id"] not in (future_due["id"], future_doc["id"])
        for row in run["exceptions"]
    )


def test_R2R_66_run_excludes_inactive_suppliers(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR66-INACT")
    supplier = ledger_session.get(Supplier, uuid.UUID(w["supplier"]["id"]))
    assert supplier is not None
    supplier.is_active = False
    ledger_session.commit()
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    assert run["suppliers"] == []
    inactive = _exceptions(run, "INACTIVE_SUPPLIER")
    assert len(inactive) == 1
    assert inactive[0]["purchase_invoice_id"] == invoice["id"]


def test_R2R_66_run_reports_missing_bank_details(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR66-BANK")
    bank_id = _bank_id(admin_client)
    # No bank details at all: reported, never silently selected.
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    missing = _exceptions(run, "MISSING_BANK_DETAILS")
    assert len(missing) == 1
    assert missing[0]["purchase_invoice_id"] == invoice["id"]
    assert _lines_by_invoice(run) == {}
    # Partial details (no sort code) still block.
    _set_bank_details(admin_client, w["supplier"]["id"], sort_code=None)
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    assert len(_exceptions(run, "MISSING_BANK_DETAILS")) == 1
    assert _lines_by_invoice(run) == {}
    # Complete details select the invoice.
    _set_bank_details(admin_client, w["supplier"]["id"])
    run = _propose_ok(admin_client, bank_id, supplier_id=w["supplier"]["id"])
    assert set(_lines_by_invoice(run)) == {invoice["id"]}
    assert _exceptions(run, "MISSING_BANK_DETAILS") == []


def test_R2R_66_run_reports_missing_due_date_and_unsupported_currency(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, no_due = recorded_invoice(admin_client, w, reference="PR66-NODUE")
    row = ledger_session.get(PurchaseInvoice, uuid.UUID(no_due["id"]))
    assert row is not None
    row.due_date = None
    ledger_session.commit()
    _po, _grn, foreign = recorded_invoice(admin_client, w, reference="PR66-FX")
    _restamp_invoice(ledger_session, foreign["id"], currency_code="EUR")
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    assert _lines_by_invoice(run) == {}
    missing_due = _exceptions(run, "MISSING_DUE_DATE")
    assert [item["purchase_invoice_id"] for item in missing_due] == [no_due["id"]]
    unsupported = _exceptions(run, "UNSUPPORTED_CURRENCY")
    assert [item["purchase_invoice_id"] for item in unsupported] == [foreign["id"]]


def test_R2R_66_propose_rejects_future_run_date_and_inactive_bank(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    bank_id = _bank_id(admin_client)
    future = _propose(
        admin_client,
        bank_id,
        run_date=date.today() + timedelta(days=1),
        supplier_id=w["supplier"]["id"],
    )
    assert future.status_code == 422, future.text
    assert future.json()["error"]["details"]["reason"] == "future_run_date"
    bank = ledger_session.get(BankAccount, uuid.UUID(bank_id))
    assert bank is not None
    bank.is_active = False
    ledger_session.commit()
    try:
        inactive = _propose(admin_client, bank_id, supplier_id=w["supplier"]["id"])
        assert inactive.status_code == 422, inactive.text
        assert inactive.json()["error"]["details"]["reason"] == "inactive_bank_account"
    finally:
        bank.is_active = True
        ledger_session.commit()


# ---------------------------------------------------------------------------
# R2R-67 netting, never-negative, adjustments
# ---------------------------------------------------------------------------


def test_R2R_67_run_nets_credits_and_debit_notes(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po1, grn1, inv1 = recorded_invoice(admin_client, w, reference="PR67-N1", quantity="5")
    _po2, _grn2, inv2 = recorded_invoice(admin_client, w, reference="PR67-N2", quantity="3")
    _po3, _grn3, inv3 = recorded_invoice(admin_client, w, reference="PR67-N3", quantity="5")
    # Proposal order is deterministic: inv1 oldest due, then inv2.
    _restamp_invoice(
        ledger_session,
        inv1["id"],
        document_date=date.today() - timedelta(days=2),
        due_date=date.today() - timedelta(days=2),
    )
    _restamp_invoice(
        ledger_session,
        inv2["id"],
        document_date=date.today() - timedelta(days=1),
        due_date=date.today() - timedelta(days=1),
    )
    # Two debit notes on inv1 (12.00 each); one 50.00 credit spanning both.
    post_return_ok(admin_client, return_payload(grn1, inv1, quantity="1"))
    post_return_ok(admin_client, return_payload(grn1, inv1, quantity="1"))
    post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "110.00",
            allocations=[alloc(inv3["id"], "60.00")],
        ),
    )
    credit = open_credits(admin_client, w["supplier"]["id"])[0]
    assert dec(credit["remaining_amount"]) == Decimal("50.00")

    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    lines = _lines_by_invoice(run)
    # inv3 is fully paid (excluded); inv1 nets DN 24 + credit 36; inv2 takes
    # the remaining credit 14 + cash 22.
    assert set(lines) == {inv1["id"], inv2["id"]}
    assert dec(lines[inv1["id"]]["dn_amount"]) == Decimal("24.00")
    assert dec(lines[inv1["id"]]["credit_amount"]) == Decimal("36.00")
    assert dec(lines[inv1["id"]]["cash_amount"]) == Decimal("0.00")
    assert dec(lines[inv2["id"]]["dn_amount"]) == Decimal("0.00")
    assert dec(lines[inv2["id"]]["credit_amount"]) == Decimal("14.00")
    assert dec(lines[inv2["id"]]["cash_amount"]) == Decimal("22.00")
    assert dec(run["total_invoice_amount"]) == Decimal("96.00")
    assert dec(run["total_debit_note_amount"]) == Decimal("24.00")
    assert dec(run["total_credit_amount"]) == Decimal("50.00")
    assert dec(run["total_cash_amount"]) == Decimal("22.00")
    assert run["payment_count"] == 1
    assert _exceptions(run, "UNAPPLIED_DEBIT_NOTE") == []
    assert _exceptions(run, "UNAPPLIED_CREDIT") == []

    # Unique-index regression at the write path: one payment settles inv1
    # through two debit notes and inv1+inv2 through the same credit.
    notes = _debit_notes_for(ledger_session, inv1["id"])
    assert len(notes) == 2
    payment = PaymentService(ledger_session).post(
        "admin",
        supplier_id=uuid.UUID(w["supplier"]["id"]),
        payment_method_id=uuid.UUID(payment_method_id(admin_client)),
        amount=Decimal("22.00"),
        allocations=[
            AllocationInput(
                purchase_invoice_id=uuid.UUID(inv1["id"]),
                amount=Decimal("12.00"),
                debit_note_id=notes[0].id,
            ),
            AllocationInput(
                purchase_invoice_id=uuid.UUID(inv1["id"]),
                amount=Decimal("12.00"),
                debit_note_id=notes[1].id,
            ),
            AllocationInput(
                purchase_invoice_id=uuid.UUID(inv1["id"]),
                amount=Decimal("36.00"),
                party_credit_id=uuid.UUID(credit["id"]),
            ),
            AllocationInput(
                purchase_invoice_id=uuid.UUID(inv2["id"]),
                amount=Decimal("14.00"),
                party_credit_id=uuid.UUID(credit["id"]),
            ),
            AllocationInput(purchase_invoice_id=uuid.UUID(inv2["id"]), amount=Decimal("22.00")),
        ],
    )
    ledger_session.commit()
    sources = sorted(row.source_type for row in payment.allocations)
    assert sources == ["CASH", "DEBIT_NOTE", "DEBIT_NOTE", "PARTY_CREDIT", "PARTY_CREDIT"]
    assert invoice_status(admin_client, inv1["id"]) == "PAID"
    assert invoice_status(admin_client, inv2["id"]) == "PAID"


def test_R2R_67_run_never_proposes_negative_payment(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="PR67-ZERO")
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))  # DN 24.00
    post_payment_ok(
        admin_client,
        payment_payload(admin_client, w["supplier"]["id"], "36.00", is_prepayment=True),
    )
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    line = _lines_by_invoice(run)[invoice["id"]]
    assert dec(line["dn_amount"]) == Decimal("24.00")
    assert dec(line["credit_amount"]) == Decimal("36.00")
    assert dec(line["cash_amount"]) == Decimal("0.00")
    assert dec(run["total_cash_amount"]) == Decimal("0.00")
    assert run["payment_count"] == 0
    zero_net = _exceptions(run, "ZERO_NET_SUPPLIER")
    assert len(zero_net) == 1
    assert zero_net[0]["supplier_id"] == w["supplier"]["id"]


def test_R2R_67_run_reduction_requires_reason(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR67-ADJ")
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    line = _lines_by_invoice(run)[invoice["id"]]
    url = f"/api/v1/payment-runs/{run['id']}/lines/{line['id']}"

    blank = admin_client.patch(
        url,
        json={"adjusted_amount": "30.00", "reason": "  "},
        headers=idempotency_headers(),
    )
    assert blank.status_code == 422, blank.text
    assert blank.json()["error"]["details"]["reason"] == "reason_required"

    too_much = admin_client.patch(
        url,
        json={"adjusted_amount": "70.00", "reason": "Pay more than owed"},
        headers=idempotency_headers(),
    )
    assert too_much.status_code == 422, too_much.text
    assert too_much.json()["error"]["details"]["reason"] == "adjusted_amount_out_of_bounds"

    reduced = admin_client.patch(
        url,
        json={"adjusted_amount": "30.00", "reason": "Part payment agreed"},
        headers=idempotency_headers(),
    )
    assert reduced.status_code == 200, reduced.text
    body = reduced.json()
    assert dec(_lines_by_invoice(body)[invoice["id"]]["adjusted_amount"]) == Decimal("30.00")
    assert dec(body["total_invoice_amount"]) == Decimal("30.00")
    assert dec(body["total_cash_amount"]) == Decimal("30.00")

    excluded = admin_client.patch(
        url,
        json={"included": False, "reason": "Hold back this invoice"},
        headers=idempotency_headers(),
    )
    assert excluded.status_code == 200, excluded.text
    body = excluded.json()
    assert _lines_by_invoice(body)[invoice["id"]]["included"] is False
    assert dec(body["total_cash_amount"]) == Decimal("0.00")
    assert len(_exceptions(body, "USER_EXCLUDED")) == 1

    restored = admin_client.patch(
        url,
        json={"included": True, "adjusted_amount": "60.00", "reason": "Hold released"},
        headers=idempotency_headers(),
    )
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert dec(body["total_cash_amount"]) == Decimal("60.00")
    assert _exceptions(body, "USER_EXCLUDED") == []

    supplier_url = f"/api/v1/payment-runs/{run['id']}/suppliers/{w['supplier']['id']}"
    flipped = admin_client.patch(
        supplier_url,
        json={"included": False, "reason": "Supplier on hold"},
        headers=idempotency_headers(),
    )
    assert flipped.status_code == 200, flipped.text
    assert dec(flipped.json()["total_cash_amount"]) == Decimal("0.00")
    assert len(_exceptions(flipped.json(), "USER_EXCLUDED")) == 1
    back = admin_client.patch(
        supplier_url,
        json={"included": True, "reason": "Hold lifted"},
        headers=idempotency_headers(),
    )
    assert back.status_code == 200, back.text
    assert dec(back.json()["total_cash_amount"]) == Decimal("60.00")
    assert _exceptions(back.json(), "USER_EXCLUDED") == []


# ---------------------------------------------------------------------------
# Debit-note allocation bounds + standalone reversal (feature-12 write path)
# ---------------------------------------------------------------------------


def test_R2R_67_apply_debit_note_bounds_and_reversal(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="PR67-DNB")
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))  # DN 24.00
    note = _debit_notes_for(ledger_session, invoice["id"])[0]
    service = PaymentService(ledger_session)

    with pytest.raises(UnprocessableError) as raised:
        service.apply_debit_note(
            "admin", debit_note_id=note.id, amount=Decimal("30.00"), reason="Too much"
        )
    assert (raised.value.details or {})["reason"] == "amount_exceeds_debit_note"

    first = service.apply_debit_note(
        "admin", debit_note_id=note.id, amount=Decimal("10.00"), reason="Part settle"
    )
    assert first.allocation.source_type == "DEBIT_NOTE"
    assert first.allocation.payment_id is None
    ledger_session.commit()
    assert invoice_status(admin_client, invoice["id"]) == "PARTIALLY_PAID"

    # A second application to the same note+invoice merges into one row.
    second = service.apply_debit_note(
        "admin", debit_note_id=note.id, amount=Decimal("10.00"), reason="More"
    )
    assert second.allocation.id == first.allocation.id
    assert dec(second.allocation.amount) == Decimal("20.00")
    ledger_session.commit()

    with pytest.raises(UnprocessableError) as raised:
        service.apply_debit_note(
            "admin", debit_note_id=note.id, amount=Decimal("10.00"), reason="Over"
        )
    assert (raised.value.details or {})["reason"] == "amount_exceeds_debit_note"

    reversed_row = service.reverse_standalone_allocation(
        "admin", first.allocation.id, reason="Applied in error"
    )
    assert reversed_row.status == "REVERSED"
    ledger_session.commit()
    assert invoice_status(admin_client, invoice["id"]) == "RECORDED"
    with pytest.raises(ConflictError):
        service.reverse_standalone_allocation("admin", first.allocation.id, reason="Again")


def test_purchase_return_reversal_blocked_after_debit_note_consumed(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="PR67-GUARD")
    purchase_return = post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))
    note = _debit_notes_for(ledger_session, invoice["id"])[0]
    applied = PaymentService(ledger_session).apply_debit_note(
        "admin", debit_note_id=note.id, amount=Decimal("24.00"), reason="Consume note"
    )
    ledger_session.commit()
    blocked = admin_client.post(
        f"/api/v1/purchase-returns/{purchase_return['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["details"]["reason"] == "debit_note_has_live_allocations"
    # Reversing the stand-alone allocation lifts the guard.
    PaymentService(ledger_session).reverse_standalone_allocation(
        "admin", applied.allocation.id, reason="Undo"
    )
    ledger_session.commit()
    allowed = admin_client.post(
        f"/api/v1/purchase-returns/{purchase_return['id']}/reverse",
        json={},
        headers=idempotency_headers(),
    )
    assert allowed.status_code == 200, allowed.text


# ---------------------------------------------------------------------------
# Aged AP regression (R2R-42 tie with the unapplied-remainder component)
# ---------------------------------------------------------------------------


def _aged_control(admin_client: TestClient, code: str) -> tuple[dict[str, Any], dict[str, Any]]:
    response = admin_client.get(AP_URL)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    reconciliation: dict[str, Any] = body["reconciliation"]
    assert reconciliation["tie_claimed"] is True
    for control in reconciliation["per_control"]:
        if control["control_account_code"] == code:
            return control, reconciliation
    raise AssertionError(f"control {code} missing from reconciliation")


def test_R2R_42_aged_payables_debit_note_component_is_unapplied_remainder(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="PR67-AGED")
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))  # DN 24.00
    control, _recon = _aged_control(admin_client, "2100")
    assert dec(control["aged_total"]) == Decimal("60.00")
    assert dec(control["tb_balance"]) == Decimal("36.00")
    assert dec(control["debit_notes"]) == Decimal("-24.00")
    assert dec(control["residual_other"]) == Decimal("0.00")

    note = _debit_notes_for(ledger_session, invoice["id"])[0]
    PaymentService(ledger_session).apply_debit_note(
        "admin", debit_note_id=note.id, amount=Decimal("24.00"), reason="Fully consumed"
    )
    ledger_session.commit()
    # The allocation settles the invoice in aged AP (aged == TB now), so the
    # debit-note component is zero and the tie still holds exactly.
    control, reconciliation = _aged_control(admin_client, "2100")
    assert dec(control["aged_total"]) == Decimal("36.00")
    assert dec(control["tb_balance"]) == Decimal("36.00")
    assert dec(control["debit_notes"]) == Decimal("0")
    assert dec(control["residual_other"]) == Decimal("0.00")
    assert dec(reconciliation["grand_aged_total"]) == (
        dec(reconciliation["grand_tb_balance"])
        - dec(reconciliation["grand_unapplied_credit"])
        - dec(reconciliation["grand_debit_notes"])
        - dec(reconciliation["grand_residual_other"])
    )


# ---------------------------------------------------------------------------
# Stamping, permissions, cancel, run number
# ---------------------------------------------------------------------------


def test_payment_post_stamps_manual_entry_by_default_and_run_when_asked(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR67-STAMP")
    manual = post_payment_ok(
        admin_client,
        payment_payload(
            admin_client,
            w["supplier"]["id"],
            "10.00",
            allocations=[alloc(invoice["id"], "10.00")],
        ),
    )
    assert manual["source_type"] == "MANUAL_ENTRY"
    assert manual["source_document_type"] == "SUPPLIER"
    assert manual["source_document_id"] == w["supplier"]["id"]

    run_id = uuid.uuid4()
    service = PaymentService(ledger_session)
    stamped = service.post(
        "admin",
        supplier_id=uuid.UUID(w["supplier"]["id"]),
        payment_method_id=uuid.UUID(payment_method_id(admin_client)),
        amount=Decimal("5.00"),
        allocations=[
            AllocationInput(purchase_invoice_id=uuid.UUID(invoice["id"]), amount=Decimal("5.00"))
        ],
        source_type="PAYMENT_RUN",
        source_document_type="PAYMENT_RUN",
        source_document_id=run_id,
    )
    assert stamped.source_type == "PAYMENT_RUN"
    assert stamped.source_document_type == "PAYMENT_RUN"
    assert stamped.source_document_id == str(run_id)
    ledger_session.commit()
    ledger_session.expire_all()
    audit = ledger_session.execute(
        select(AuditEvent).where(
            AuditEvent.entity_id == str(stamped.id), AuditEvent.action == "payment.posted"
        )
    ).scalar_one()
    after_values = audit.after_values
    assert after_values is not None
    assert after_values["source_type"] == "PAYMENT_RUN"
    assert after_values["source_document_id"] == str(run_id)

    with pytest.raises(UnprocessableError) as raised:
        service.post(
            "admin",
            supplier_id=uuid.UUID(w["supplier"]["id"]),
            payment_method_id=uuid.UUID(payment_method_id(admin_client)),
            amount=Decimal("1.00"),
            source_type="BULK_IMPORT",
        )
    assert (raised.value.details or {})["field"] == "source_type"


def test_payment_run_permissions(
    admin_client: TestClient, ledger_session: Session, platform_engine: Any
) -> None:
    assert ROLE_PERMISSION_BUNDLES["FINANCE"] >= {
        "accounting:payment:view",
        "accounting:payment:run",
        "accounting:payment:pay",
        "accounting:payment:cancel",
    }
    assert "accounting:payment:view" in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:payment:run" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:payment:pay" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]
    assert "accounting:payment:cancel" not in ROLE_PERMISSION_BUNDLES["OPERATIONS"]

    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="PR67-PERM")
    admin_run = _propose_ok(admin_client, _bank_id(admin_client))

    create_user(ledger_session, login="prunops24", password=PASSWORD, role_codes=["OPERATIONS"])
    sign_in(admin_client, platform_engine, "prunops24", PASSWORD)
    assert admin_client.get("/api/v1/payment-runs").status_code == 200
    denied = _propose(admin_client, _bank_id(admin_client))
    assert denied.status_code == 403, denied.text
    denied_cancel = admin_client.post(
        f"/api/v1/payment-runs/{admin_run['id']}/cancel",
        json={"reason": "Nope"},
        headers=idempotency_headers(),
    )
    assert denied_cancel.status_code == 403, denied_cancel.text

    create_user(ledger_session, login="prunfin24", password=PASSWORD, role_codes=["FINANCE"])
    sign_in(admin_client, platform_engine, "prunfin24", PASSWORD)
    assert admin_client.get("/api/v1/payment-runs").status_code == 200
    finance_run = _propose_ok(admin_client, _bank_id(admin_client))
    cancelled = admin_client.post(
        f"/api/v1/payment-runs/{finance_run['id']}/cancel",
        json={"reason": "Proposed in error"},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED"


def test_R2R_66_cancel_requires_reason_and_proposed_state(
    admin_client: TestClient, ledger_session: Session
) -> None:
    w = invoice_world(admin_client, ledger_session)
    _set_bank_details(admin_client, w["supplier"]["id"])
    _po, _grn, invoice = recorded_invoice(admin_client, w, reference="PR66-CXL")
    run = _propose_ok(admin_client, _bank_id(admin_client), supplier_id=w["supplier"]["id"])
    cancel_url = f"/api/v1/payment-runs/{run['id']}/cancel"
    blank = admin_client.post(cancel_url, json={"reason": " "}, headers=idempotency_headers())
    assert blank.status_code == 422, blank.text
    assert blank.json()["error"]["details"]["reason"] == "reason_required"

    cancelled = admin_client.post(
        cancel_url, json={"reason": "Run created by mistake"}, headers=idempotency_headers()
    )
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["status"] == "CANCELLED"
    assert body["cancelled_reason"] == "Run created by mistake"
    assert body["cancelled_by"] is not None

    again = admin_client.post(cancel_url, json={"reason": "Again"}, headers=idempotency_headers())
    assert again.status_code == 409, again.text
    assert again.json()["error"]["details"]["reason"] == "run_not_proposed"

    line = _lines_by_invoice(run)[invoice["id"]]
    adjust = admin_client.patch(
        f"/api/v1/payment-runs/{run['id']}/lines/{line['id']}",
        json={"adjusted_amount": "10.00", "reason": "Too late"},
        headers=idempotency_headers(),
    )
    assert adjust.status_code == 409, adjust.text
    assert adjust.json()["error"]["details"]["reason"] == "run_not_proposed"


def test_run_number_prefix_fits_18_chars() -> None:
    from app.domains.finance.paymentruns.services import PaymentRunService  # noqa: F401
    from app.domains.platform.documents import document_prefix, format_document_number

    assert document_prefix("PAYMENT_RUN") == "PRUN"
    assert len(format_document_number("PRUN", date(2026, 12, 15), 1)) == 17
    assert len(format_document_number("PRUN", date(2026, 12, 15), 999)) == 17
    assert len(format_document_number("PRUN", date(2026, 12, 15), 1000)) == 18
    assert len(format_document_number("PRUN", date(2026, 12, 15), 10000)) > 18
