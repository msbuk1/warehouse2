"""Purchase invoice tests (feature 11: P2P-17..20, P2P-25, R2R-21..25,
R2R-52/54, X-27, X-28).

Covers eligibility (stock needs 40/50, non-stock from 30), the duplicate
supplier reference, the three-way match (price variance flagged, quantity
above received rejected), GRNI/VAT/PPV/AP posting with WAC neutrality,
charge copying/override rules, document vs accounting dates with the late
flag, void reversal with reference/charge release, and permissions.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import (
    Account,
    AccountDeterminationRule,
    JournalEntry,
    VatCode,
)
from app.domains.finance.ledger.service import FiscalCalendarService
from app.tests.identity.conftest import sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_purchase_orders import (
    PASSWORD,
    command,
    dec,
    get_po,
    line_payload,
    link,
    make_charge_definition,
    make_product,
    standard_po,
)
from app.tests.purchasing.test_receiving import (
    confirmed_po,
    journal_lines,
    on_hand,
    payload_for,
    post_receipt_ok,
    product_wac,
    receipt_line,
    receiving_world,
    set_tolerance,
)


def invoice_world(client: TestClient, session: Session) -> dict[str, Any]:
    """Receiving world plus VAT-input wiring and a purchase-expense default."""

    w = receiving_world(client, session)
    vat_row = session.get(VatCode, uuid.UUID(w["vat"]["id"]))
    assert vat_row is not None
    vat_input = session.execute(select(Account).where(Account.code == "2300")).scalar_one()
    vat_row.input_account_id = vat_input.id
    expense = Account(
        code="5200",
        name="Purchase Expense",
        account_type="EXPENSE",
        is_header=False,
        is_control=False,
        is_system=False,
        is_active=True,
        created_by="system",
        updated_by="system",
    )
    session.add(expense)
    session.flush()
    session.add(
        AccountDeterminationRule(
            transaction_type="GENERIC",
            role="PURCHASE_EXPENSE",
            account_id=expense.id,
            priority=0,
            is_active=True,
            created_by="system",
            updated_by="system",
        )
    )
    session.commit()
    w["expense_account_id"] = str(expense.id)
    return w


def received_po(
    client: TestClient,
    w: dict[str, Any],
    *,
    quantity: str = "5",
    unit_cost: str = "10.0000",
    charges: list[dict[str, Any]] | None = None,
    receive_quantity: str | None = None,
    extra_lines: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    po = confirmed_po(
        client, w, quantity=quantity, unit_cost=unit_cost, charges=charges, extra_lines=extra_lines
    )
    grn = post_receipt_ok(
        client,
        payload_for(
            po,
            [
                receipt_line(
                    po,
                    quantity=receive_quantity or quantity,
                    location_id=w["location"]["id"],
                )
            ],
        ),
    )
    return get_po(client, po["id"]), grn


def inv_line(
    po: dict[str, Any],
    grn: dict[str, Any],
    *,
    quantity: str,
    unit_cost: str = "10.0000",
    line_index: int = 0,
    grn_index: int = 0,
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "purchase_order_line_id": po["lines"][line_index]["id"],
        "goods_receipt_line_id": grn["lines"][grn_index]["id"],
        "quantity": quantity,
        "unit_cost": unit_cost,
    }
    payload.update(overrides)
    return payload


def invoice_payload(
    po: dict[str, Any],
    reference: str,
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "purchase_order_id": po["id"],
        "invoice_reference": reference,
        "lines": lines,
    }
    payload.update(overrides)
    return payload


def post_invoice(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/purchase-invoices", json=payload, headers=idempotency_headers())


def post_invoice_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_invoice(client, payload)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def void_invoice(client: TestClient, invoice_id: str, payload: dict[str, Any] | None = None) -> Any:
    return client.post(
        f"/api/v1/purchase-invoices/{invoice_id}/void",
        json=payload if payload is not None else {},
        headers=idempotency_headers(),
    )


def journal_map(engine: Engine, journal_id: str) -> dict[str, tuple[Decimal, Decimal]]:
    merged: dict[str, tuple[Decimal, Decimal]] = {}
    for code, debit, credit in journal_lines(engine, journal_id):
        prev_debit, prev_credit = merged.get(code, (Decimal("0.00"), Decimal("0.00")))
        merged[code] = (prev_debit + debit, prev_credit + credit)
    return merged


def journal_dates(engine: Engine, journal_id: str) -> tuple[date, date]:
    with Session(engine) as session:
        entry = session.get(JournalEntry, uuid.UUID(journal_id))
        assert entry is not None
        return entry.document_date, entry.accounting_date


# ---------------------------------------------------------------------------
# P2P-17 eligibility and quantity cap
# ---------------------------------------------------------------------------


def test_P2P_17_invoice_before_receipt_is_rejected(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po = confirmed_po(admin_client, w, quantity="5")  # status 30, no receipt yet
    response = post_invoice(
        admin_client,
        invoice_payload(
            po,
            "INV-EARLY-1",
            [
                {
                    "purchase_order_line_id": po["lines"][0]["id"],
                    "goods_receipt_line_id": str(uuid.uuid4()),
                    "quantity": "1",
                    "unit_cost": "10.0000",
                }
            ],
        ),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "invoice_before_receipt"


def test_P2P_17_invoiced_quantity_cannot_exceed_received(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    response = post_invoice(
        admin_client,
        invoice_payload(po, "INV-QTY-1", [inv_line(po, grn, quantity="6")]),
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "quantity_above_received"


# ---------------------------------------------------------------------------
# P2P-18 / R2R-22 duplicate supplier reference
# ---------------------------------------------------------------------------


def test_P2P_18_duplicate_supplier_reference_is_rejected(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    post_invoice_ok(
        admin_client, invoice_payload(po, "INV-DUP-1", [inv_line(po, grn, quantity="2")])
    )
    other_po, other_grn = received_po(admin_client, w, quantity="5")
    response = post_invoice(
        admin_client,
        invoice_payload(other_po, "INV-DUP-1", [inv_line(other_po, other_grn, quantity="2")]),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "duplicate_supplier_reference"


def test_R2R_22_supplier_reference_unique(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    post_invoice_ok(
        admin_client, invoice_payload(po, "INV-UNIQ-1", [inv_line(po, grn, quantity="1")])
    )
    response = post_invoice(
        admin_client,
        invoice_payload(po, "INV-UNIQ-1", [inv_line(po, grn, quantity="1")]),
    )
    assert response.status_code == 409, response.text


# ---------------------------------------------------------------------------
# P2P-19 three-way match
# ---------------------------------------------------------------------------


def test_P2P_19_match_result_is_recorded(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-MATCH-1", [inv_line(po, grn, quantity="5")])
    )
    assert body["status"] == "RECORDED"
    assert body["match_result"] == "MATCHED"
    assert body["lines"][0]["match_result"] == "MATCHED"
    assert dec(body["lines"][0]["price_variance_amount"]) == Decimal("0.00")
    match = admin_client.get(f"/api/v1/purchase-invoices/{body['id']}/match")
    assert match.status_code == 200, match.text
    match_body = match.json()
    assert match_body["match_result"] == "MATCHED"
    assert match_body["lines"][0]["goods_receipt_line_id"] == grn["lines"][0]["id"]
    assert dec(match_body["lines"][0]["expected_unit_cost"]) == Decimal("10.0000")


def test_P2P_19_price_variance_is_flagged_not_blocked(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-VAR-1", [inv_line(po, grn, quantity="5", unit_cost="12.0000")]),
    )
    assert body["match_result"] == "PRICE_VARIANCE"
    line = body["lines"][0]
    assert line["match_result"] == "PRICE_VARIANCE"
    assert dec(line["expected_unit_cost"]) == Decimal("10.0000")
    assert dec(line["unit_cost"]) == Decimal("12.0000")
    assert dec(line["price_variance_amount"]) == Decimal("10.00")


def test_price_tolerance_setting_allows_small_variance(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    settings = set_tolerance(admin_client, invoice_price_tolerance_percent="10.0000")
    assert dec(settings["invoice_price_tolerance_percent"]) == Decimal("10.0000")
    po, grn = received_po(admin_client, w, quantity="5")
    # 11.0000 vs expected 10.0000 is inside 10%: MATCHED, PPV still posts.
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-TOL-1", [inv_line(po, grn, quantity="5", unit_cost="11.0000")]),
    )
    assert body["match_result"] == "MATCHED"
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["5150"] == (Decimal("5.00"), Decimal("0.00"))


# ---------------------------------------------------------------------------
# P2P-20 / R2R-25 posting
# ---------------------------------------------------------------------------


def test_P2P_20_invoice_posts_grni_vat_ppv_ap(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-POST-1", [inv_line(po, grn, quantity="5", unit_cost="12.0000")]),
    )
    assert body["journal_entry_id"] is not None
    assert dec(body["line_net_total"]) == Decimal("60.00")
    assert dec(body["line_vat_total"]) == Decimal("12.00")
    assert dec(body["grand_total"]) == Decimal("72.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2150"] == (Decimal("50.00"), Decimal("0.00"))  # Dr GRNI at receipt net
    assert lines["2300"] == (Decimal("12.00"), Decimal("0.00"))  # Dr VAT Input
    assert lines["5150"] == (Decimal("10.00"), Decimal("0.00"))  # Dr PPV
    assert lines["2100"] == (Decimal("0.00"), Decimal("72.00"))  # Cr AP gross


def test_P2P_20_invoice_does_not_debit_inventory_again(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-NOINV-1", [inv_line(po, grn, quantity="5", unit_cost="12.0000")]),
    )
    invoice_codes = {
        code for code, _d, _c in journal_lines(platform_engine, body["journal_entry_id"])
    }
    assert "1300" not in invoice_codes
    # The only Inventory debit in the ledger is still the receipt's 50.00.
    receipt_lines = journal_map(platform_engine, grn["journal_entry_id"])
    assert receipt_lines["1300"] == (Decimal("50.00"), Decimal("0.00"))
    assert on_hand(platform_engine, w["product"]["id"]) == Decimal("5")


def test_R2R_25_ppv_posting(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    # Invoiced below receipt cost: the variance credits PPV.
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-PPV-1", [inv_line(po, grn, quantity="5", unit_cost="8.0000")]),
    )
    assert dec(body["lines"][0]["price_variance_amount"]) == Decimal("-10.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["2150"] == (Decimal("50.00"), Decimal("0.00"))
    assert lines["2300"] == (Decimal("8.00"), Decimal("0.00"))
    assert lines["5150"] == (Decimal("0.00"), Decimal("10.00"))  # Cr PPV
    assert lines["2100"] == (Decimal("0.00"), Decimal("48.00"))
    assert dec(body["grand_total"]) == Decimal("48.00")


def test_wac_unchanged_by_invoice(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    assert product_wac(platform_engine, w["product"]["id"]) == dec("10.0000")
    post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-WAC-1", [inv_line(po, grn, quantity="5", unit_cost="12.0000")]),
    )
    assert product_wac(platform_engine, w["product"]["id"]) == dec("10.0000")


# ---------------------------------------------------------------------------
# P2P-25 / X-28 charges
# ---------------------------------------------------------------------------


def test_P2P_25_purchase_charge_posts_to_expense_not_inventory(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client,
        code="FR-INV-25",
        basis="FLAT",
        applies_per="ORDER",
        rate="5.0000",
        vat_code_id=w["vat"]["id"],
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-CHG-25", [inv_line(po, grn, quantity="5")])
    )
    assert len(body["charges"]) == 1
    assert dec(body["charge_net_total"]) == Decimal("5.00")
    assert dec(body["charge_vat_total"]) == Decimal("1.00")
    assert dec(body["grand_total"]) == Decimal("66.00")
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["5200"] == (Decimal("5.00"), Decimal("0.00"))  # Dr charge expense
    assert lines["2300"] == (Decimal("11.00"), Decimal("0.00"))  # line VAT 10 + charge VAT 1
    assert lines["2100"] == (Decimal("0.00"), Decimal("66.00"))
    assert "1300" not in lines
    assert product_wac(platform_engine, w["product"]["id"]) == dec("10.0000")


def test_X_28_purchase_invoice_copies_po_charge(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client, code="FR-X28-1", basis="FLAT", applies_per="ORDER", rate="5.0000"
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    po_charge = po["charges"][0]
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-X28-1", [inv_line(po, grn, quantity="5")])
    )
    assert len(body["charges"]) == 1
    charge = body["charges"][0]
    assert charge["source_charge_id"] == po_charge["id"]
    assert charge["source_purchase_order_charge_id"] == po_charge["id"]
    assert charge["source_receipt_charge_id"] is None
    assert charge["applies_per"] == "ORDER"
    assert dec(charge["amount"]) == Decimal("5.00")


def test_X_28_purchase_charge_override_requires_reason(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client, code="FR-X28-2", basis="FLAT", applies_per="ORDER", rate="5.0000"
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    po_charge_id = po["charges"][0]["id"]
    missing_reason = post_invoice(
        admin_client,
        invoice_payload(
            po,
            "INV-X28-2",
            [inv_line(po, grn, quantity="5")],
            charge_overrides=[{"source_charge_id": po_charge_id, "override_amount": "7.5000"}],
        ),
    )
    assert missing_reason.status_code == 422, missing_reason.text
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-X28-2",
            [inv_line(po, grn, quantity="5")],
            charge_overrides=[
                {
                    "source_charge_id": po_charge_id,
                    "override_amount": "7.5000",
                    "override_reason": "Supplier charged actual freight.",
                }
            ],
        ),
    )
    charge = body["charges"][0]
    assert charge["is_overridden"] is True
    assert dec(charge["effective_amount"]) == Decimal("7.50")
    assert dec(body["charge_net_total"]) == Decimal("7.50")


def test_order_charge_copied_once_only(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client, code="FR-ONCE-1", basis="FLAT", applies_per="ORDER", rate="5.0000"
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    first = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-ONCE-1", [inv_line(po, grn, quantity="2")])
    )
    assert len(first["charges"]) == 1
    second = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-ONCE-2", [inv_line(po, grn, quantity="3")])
    )
    assert second["charges"] == []
    assert dec(second["charge_net_total"]) == Decimal("0.00")


def test_receipt_charge_copied_from_goods_receipt_charge(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client, code="RCPT-INV-1", basis="WEIGHT", applies_per="RECEIPT", rate="1.0000"
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="4",
        receive_quantity="2",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    assert len(grn["charges"]) == 1
    grn_charge = grn["charges"][0]
    assert dec(grn_charge["amount"]) == Decimal("4.00")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-RCPT-1", [inv_line(po, grn, quantity="2")])
    )
    assert len(body["charges"]) == 1
    charge = body["charges"][0]
    assert charge["applies_per"] == "RECEIPT"
    assert charge["source_receipt_charge_id"] == grn_charge["id"]
    assert charge["source_charge_id"] == grn_charge["source_charge_id"]
    assert dec(charge["amount"]) == Decimal("4.00")


# ---------------------------------------------------------------------------
# R2R-21 eligibility
# ---------------------------------------------------------------------------


def test_R2R_21_invoice_requires_received_po(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    entered = standard_po(admin_client, w)  # status 20
    response = post_invoice(
        admin_client,
        invoice_payload(
            entered,
            "INV-R21-1",
            [
                {
                    "purchase_order_line_id": entered["lines"][0]["id"],
                    "goods_receipt_line_id": str(uuid.uuid4()),
                    "quantity": "1",
                    "unit_cost": "10.0000",
                }
            ],
        ),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "not_invoicable"


def test_R2R_24_quantity_above_received_rejected(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5", receive_quantity="3")
    response = post_invoice(
        admin_client,
        invoice_payload(po, "INV-R24-1", [inv_line(po, grn, quantity="4")]),
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "quantity_above_received"


def test_cumulative_invoiced_quantity_cap_across_invoices(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    post_invoice_ok(
        admin_client, invoice_payload(po, "INV-CUM-1", [inv_line(po, grn, quantity="3")])
    )
    after_first = get_po(admin_client, po["id"])
    assert dec(after_first["lines"][0]["quantity_invoiced"]) == Decimal("3")
    response = post_invoice(
        admin_client,
        invoice_payload(po, "INV-CUM-2", [inv_line(po, grn, quantity="3")]),
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"]["reason"] == "quantity_above_received"
    # The remaining 2 still invoice cleanly.
    post_invoice_ok(
        admin_client, invoice_payload(po, "INV-CUM-3", [inv_line(po, grn, quantity="2")])
    )


# ---------------------------------------------------------------------------
# R2R-52 / R2R-54 dates and AP cutoff
# ---------------------------------------------------------------------------


def test_R2R_52_purchase_invoice_within_ap_window_posts_in_document_period(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-R52-1",
            [inv_line(po, grn, quantity="5")],
            document_date=date.today().isoformat(),
        ),
    )
    assert body["is_late"] is False
    assert body["document_date"] == date.today().isoformat()
    assert body["accounting_date"] == body["document_date"]
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == date.today()
    assert accounting_date == date.today()


def _late_world(client: TestClient, session: Session) -> dict[str, Any]:
    FiscalCalendarService(session).generate_fiscal_year(
        actor="system", today=date.today() - timedelta(days=40)
    )
    session.commit()
    return invoice_world(client, session)


def test_R2R_54_late_purchase_invoice_posts_in_current_period_and_keeps_document_date(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = _late_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    document_date = date.today() - timedelta(days=40)
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-R54-1",
            [inv_line(po, grn, quantity="5")],
            document_date=document_date.isoformat(),
        ),
    )
    assert body["document_date"] == document_date.isoformat()
    assert body["accounting_date"] == date.today().isoformat()
    _doc, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert accounting_date == date.today()


def test_R2R_54_late_purchase_invoice_is_flagged(
    admin_client: TestClient, po_session: Session
) -> None:
    w = _late_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    document_date = date.today() - timedelta(days=40)
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-R54-2",
            [inv_line(po, grn, quantity="5")],
            document_date=document_date.isoformat(),
        ),
    )
    assert body["is_late"] is True


# ---------------------------------------------------------------------------
# X-27 lineage
# ---------------------------------------------------------------------------


def test_X_27_invoice_line_references_receipt_line(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-X27-1", [inv_line(po, grn, quantity="5")])
    )
    line = body["lines"][0]
    assert line["purchase_order_line_id"] == po["lines"][0]["id"]
    assert line["goods_receipt_line_id"] == grn["lines"][0]["id"]
    assert body["purchase_order_id"] == po["id"]
    # A GRN line from another PO is rejected (child must belong to the header).
    other_po, other_grn = received_po(admin_client, w, quantity="5")
    response = post_invoice(
        admin_client,
        invoice_payload(other_po, "INV-X27-2", [inv_line(po, grn, quantity="1")]),
    )
    assert response.status_code == 422, response.text
    _ = other_grn


# ---------------------------------------------------------------------------
# Non-stock exception (ADR-0010)
# ---------------------------------------------------------------------------


def test_non_stock_invoice_from_confirmed_po(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    service_product = make_product(
        admin_client,
        sku="SKU-SVC-INV",
        type_code="SERVICE",
        vat_code_id=w["vat"]["id"],
    )
    link(admin_client, product_id=service_product["id"], warehouse_id=w["warehouse"]["id"])
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(service_product["id"], quantity="3", unit_cost="10.0000")],
    )
    confirmed = command(admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()
    assert po["status"] == 30  # never received: invoicing allowed for non-stock
    body = post_invoice_ok(
        admin_client,
        invoice_payload(
            po,
            "INV-SVC-1",
            [
                {
                    "purchase_order_line_id": po["lines"][0]["id"],
                    "quantity": "3",
                    "unit_cost": "10.0000",
                }
            ],
        ),
    )
    line = body["lines"][0]
    assert line["is_stock_line"] is False
    assert line["goods_receipt_line_id"] is None
    assert line["purchase_expense_account_id"] == w["expense_account_id"]
    assert body["match_result"] == "MATCHED"
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["5200"] == (Decimal("30.00"), Decimal("0.00"))  # Dr Purchase Expense
    assert lines["2300"] == (Decimal("6.00"), Decimal("0.00"))  # Dr VAT Input
    assert lines["2100"] == (Decimal("0.00"), Decimal("36.00"))  # Cr AP
    assert "2150" not in lines  # no GRNI for non-stock


def test_mixed_invoice_before_receipt_is_rejected(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    service_product = make_product(
        admin_client,
        sku="SKU-SVC-MIX",
        type_code="SERVICE",
        vat_code_id=w["vat"]["id"],
    )
    link(admin_client, product_id=service_product["id"], warehouse_id=w["warehouse"]["id"])
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(service_product["id"], quantity="2", unit_cost="10.0000"),
        ],
    )
    confirmed = command(admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()
    # The service line alone would be fine from 30; the stock line is not.
    response = post_invoice(
        admin_client,
        invoice_payload(
            po,
            "INV-MIX-1",
            [
                {
                    "purchase_order_line_id": po["lines"][0]["id"],
                    "goods_receipt_line_id": str(uuid.uuid4()),
                    "quantity": "1",
                    "unit_cost": "10.0000",
                },
                {
                    "purchase_order_line_id": po["lines"][1]["id"],
                    "quantity": "2",
                    "unit_cost": "10.0000",
                },
            ],
        ),
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "invoice_before_receipt"


# ---------------------------------------------------------------------------
# Void (R2R-23)
# ---------------------------------------------------------------------------


def test_void_reverses_journal_restores_po_and_frees_reference(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = invoice_world(admin_client, po_session)
    definition = make_charge_definition(
        admin_client, code="FR-VOID-1", basis="FLAT", applies_per="ORDER", rate="5.0000"
    )
    po, grn = received_po(
        admin_client,
        w,
        quantity="5",
        charges=[{"charge_definition_id": definition["id"]}],
    )
    body = post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-VOID-1", [inv_line(po, grn, quantity="5", unit_cost="12.0000")]),
    )
    assert dec(get_po(admin_client, po["id"])["lines"][0]["quantity_invoiced"]) == Decimal("5")

    voided_response = void_invoice(admin_client, body["id"], {"reason": "Supplier reissued."})
    assert voided_response.status_code == 200, voided_response.text
    voided = voided_response.json()
    assert voided["status"] == "VOID"
    assert voided["void_reason"] == "Supplier reissued."
    assert voided["reversal_journal_entry_id"] is not None
    # Original visible and REVERSED; the reversal POSTED with mirrored GRNI/VAT/PPV/AP.
    with Session(platform_engine) as session:
        original = session.get(JournalEntry, uuid.UUID(body["journal_entry_id"]))
        assert original is not None and original.status == "REVERSED"
    reversal_lines = journal_map(platform_engine, voided["reversal_journal_entry_id"])
    assert reversal_lines["2150"] == (Decimal("0.00"), Decimal("50.00"))
    assert reversal_lines["5150"] == (Decimal("0.00"), Decimal("10.00"))
    assert reversal_lines["2100"] == (Decimal("77.00"), Decimal("0.00"))  # 72 + charge 5
    # PO counter rolled back; original invoice still readable.
    assert dec(get_po(admin_client, po["id"])["lines"][0]["quantity_invoiced"]) == Decimal("0")
    fetched = admin_client.get(f"/api/v1/purchase-invoices/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["status"] == "VOID"
    # Reference and charge freed: the same reference records cleanly again,
    # and the order charge copies again on the reissue.
    reissued = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-VOID-1", [inv_line(po, grn, quantity="5")])
    )
    assert len(reissued["charges"]) == 1


def test_void_blocked_when_already_void(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-VOID-2", [inv_line(po, grn, quantity="5")])
    )
    assert void_invoice(admin_client, body["id"]).status_code == 200
    again = void_invoice(admin_client, body["id"])
    assert again.status_code == 409, again.text
    assert again.json()["error"]["details"]["reason"] == "already_void"


def test_invoice_immutable_no_edit_or_delete(admin_client: TestClient, po_session: Session) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    body = post_invoice_ok(
        admin_client, invoice_payload(po, "INV-IMM-1", [inv_line(po, grn, quantity="5")])
    )
    assert admin_client.delete(f"/api/v1/purchase-invoices/{body['id']}").status_code == 405
    assert (
        admin_client.patch(
            f"/api/v1/purchase-invoices/{body['id']}",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 405
    )
    fetched = admin_client.get(f"/api/v1/purchase-invoices/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["status"] == "RECORDED"
    assert fetched.json()["lines"][0]["goods_receipt_line_id"] == grn["lines"][0]["id"]


# ---------------------------------------------------------------------------
# Permissions and listing
# ---------------------------------------------------------------------------


def test_invoice_permissions_denied(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    from app.tests.identity.conftest import create_user

    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="5")
    payload = invoice_payload(po, "INV-PERM-1", [inv_line(po, grn, quantity="5")])

    create_user(
        po_session,
        login="invoiceviewer11",
        password=PASSWORD,
        permission_codes=["purchasing:invoice:view"],
    )
    create_user(
        po_session,
        login="invoicecreator11",
        password=PASSWORD,
        permission_codes=["purchasing:invoice:view", "purchasing:invoice:create"],
    )
    create_user(
        po_session,
        login="invoicenoperm11",
        password=PASSWORD,
        permission_codes=["dashboard:view"],
    )

    sign_in(admin_client, platform_engine, "invoiceviewer11", PASSWORD)
    assert admin_client.get("/api/v1/purchase-invoices").status_code == 200
    assert post_invoice(admin_client, payload).status_code == 403

    sign_in(admin_client, platform_engine, "invoicecreator11", PASSWORD)
    created = post_invoice(admin_client, payload)
    assert created.status_code == 201, created.text
    created_id = created.json()["id"]
    assert void_invoice(admin_client, created_id).status_code == 403

    sign_in(admin_client, platform_engine, "invoicenoperm11", PASSWORD)
    assert admin_client.get("/api/v1/purchase-invoices").status_code == 403
    assert post_invoice(admin_client, payload).status_code == 403


def test_invoice_list_filters_and_validation_branches(
    admin_client: TestClient, po_session: Session
) -> None:
    w = invoice_world(admin_client, po_session)
    po, grn = received_po(admin_client, w, quantity="8")
    post_invoice_ok(
        admin_client, invoice_payload(po, "INV-LIST-1", [inv_line(po, grn, quantity="3")])
    )
    post_invoice_ok(
        admin_client,
        invoice_payload(po, "INV-LIST-2", [inv_line(po, grn, quantity="2", unit_cost="12.0000")]),
    )
    by_po = admin_client.get("/api/v1/purchase-invoices", params={"purchase_order_id": po["id"]})
    assert by_po.status_code == 200, by_po.text
    assert len(by_po.json()["data"]) == 2
    by_status = admin_client.get("/api/v1/purchase-invoices", params={"status": "RECORDED"})
    assert len(by_status.json()["data"]) == 2
    by_match = admin_client.get(
        "/api/v1/purchase-invoices", params={"match_result": "PRICE_VARIANCE"}
    )
    rows = by_match.json()["data"]
    assert len(rows) == 1
    assert rows[0]["invoice_reference"] == "INV-LIST-2"
    by_search = admin_client.get("/api/v1/purchase-invoices", params={"search": "INV-LIST-1"})
    assert len(by_search.json()["data"]) == 1
    by_filter = admin_client.get("/api/v1/purchase-invoices", params={"filter": "status:RECORDED"})
    assert len(by_filter.json()["data"]) == 2
    by_supplier = admin_client.get(
        "/api/v1/purchase-invoices", params={"supplier_id": w["supplier"]["id"]}
    )
    assert len(by_supplier.json()["data"]) == 2
    not_late = admin_client.get("/api/v1/purchase-invoices", params={"is_late": False})
    assert len(not_late.json()["data"]) == 2
    by_dates = admin_client.get(
        "/api/v1/purchase-invoices",
        params={
            "date_from": (date.today() - timedelta(days=1)).isoformat(),
            "date_to": (date.today() + timedelta(days=1)).isoformat(),
        },
    )
    assert len(by_dates.json()["data"]) == 2
    by_filter_terms = admin_client.get(
        "/api/v1/purchase-invoices",
        params={"filter": "is_late:false,match_result:PRICE_VARIANCE"},
    )
    assert len(by_filter_terms.json()["data"]) == 1
    assert (
        admin_client.get("/api/v1/purchase-invoices", params={"status": "NOPE"}).status_code == 422
    )
    assert (
        admin_client.get("/api/v1/purchase-invoices", params={"match_result": "NOPE"}).status_code
        == 422
    )
    detail = admin_client.get(f"/api/v1/purchase-invoices/{by_match.json()['data'][0]['id']}")
    assert detail.status_code == 200
    assert detail.headers.get("ETag") == f'"{detail.json()["version"]}"'
    missing = admin_client.get(f"/api/v1/purchase-invoices/{uuid.uuid4()}")
    assert missing.status_code == 404
