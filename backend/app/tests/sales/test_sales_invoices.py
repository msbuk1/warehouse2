"""Sales invoice, receipt, credit note, return and write-off tests (feature 17).

Covers O2C-29..31, O2C-33..37, R2R-10..20, R2R-32..34, R2R-49, R2R-51,
R2R-53/54, R2R-82/83, X-27, X-28 and GLD-05 (spec step 11 names verbatim),
plus extras: mixed stock/non-stock invoice, cumulative partial-shipment
invoicing, overpayment credit then credit-sourced settlement, the real
credit-exposure port blocking acknowledgment (and warn-only unchanged),
quarantine/scrap paths, non-stocked RMA completion, cumulative
creditable across two credit notes, void freeing the order charge, and
per-scope permission denials.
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
    AccountingPeriod,
    JournalEntry,
    VatCode,
)
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.partners.models import Customer
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.invoices.services import (
    CreditNoteLineInput,
    SalesInvoiceLineInput,
    SalesInvoiceService,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_payments_returns import payment_method_id
from app.tests.purchasing.test_purchase_invoices import journal_dates, journal_map
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    allocate_ok,
    balance_row,
    create_shipment_ok,
    dispatch_ok,
    fulfil_world,
    pick_ok,
    stock_in,
)
from app.tests.sales.test_sales_orders import (
    PASSWORD,
    command,
    dec,
    get_so,
    line_payload,
    make_charge_definition,
    make_customer,
    make_product,
    standard_so,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def sales_world(client: TestClient, session: Session) -> dict[str, Any]:
    """Fulfilment world plus the VAT-output account wiring (GLD-06)."""
    w = fulfil_world(client, session)
    vat_row = session.get(VatCode, uuid.UUID(w["vat"]["id"]))
    assert vat_row is not None
    vat_output = session.execute(select(Account).where(Account.code == "2200")).scalar_one()
    vat_row.output_account_id = vat_output.id
    session.commit()
    return w


def on_hand_at(session: Session, w: dict[str, Any], location_key: str = "loc_a") -> Decimal:
    row = balance_row(session, product_id=w["product"]["id"], location_id=w[location_key]["id"])
    assert row is not None
    return Decimal(str(row.on_hand))


def shipped_order(
    client: TestClient,
    w: dict[str, Any],
    *,
    quantity: str = "5",
    stock_quantity: str = "10",
    unit_cost: str = "2.0000",
    pick_quantity: str | None = None,
    customer_id: str | None = None,
    product_id: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Stocked, acknowledged, dispatched order; returns (order, shipment)."""
    if stock_quantity != "0":
        stock_in(
            client,
            w,
            quantity=stock_quantity,
            unit_cost=unit_cost,
            product_id=product_id,
        )
    overrides: dict[str, Any] = {}
    if customer_id is not None:
        overrides["customer_id"] = customer_id
    order = standard_so(
        client,
        w,
        lines=[line_payload(product_id or w["product"]["id"], quantity=quantity)],
        **overrides,
    )
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    if pick_quantity is not None:
        pick_ok(
            client,
            shipment["id"],
            [
                {
                    "shipment_line_id": shipment["lines"][0]["id"],
                    "quantity_picked": pick_quantity,
                    "short_pick_reason": "Partial pick for test.",
                }
            ],
        )
    dispatched = dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    return get_so(client, order["id"]), dispatched


def issue_invoice(
    client: TestClient,
    order: dict[str, Any],
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> Any:
    payload: dict[str, Any] = {"sales_order_id": order["id"], "lines": lines}
    payload.update(overrides)
    return client.post("/api/v1/sales-invoices", json=payload, headers=idempotency_headers())


def issue_invoice_ok(
    client: TestClient, order: dict[str, Any], lines: list[dict[str, Any]], **overrides: Any
) -> dict[str, Any]:
    response = issue_invoice(client, order, lines, **overrides)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def inv_line(
    order: dict[str, Any], shipment_line_id: str, quantity: str, line_index: int = 0
) -> dict[str, Any]:
    return {
        "sales_order_line_id": order["lines"][line_index]["id"],
        "shipment_line_id": shipment_line_id,
        "quantity": quantity,
    }


def get_invoice(client: TestClient, invoice_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/sales-invoices/{invoice_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def issue_credit_note(
    client: TestClient,
    original_invoice_id: str,
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> Any:
    payload: dict[str, Any] = {"original_invoice_id": original_invoice_id, "lines": lines}
    payload.update(overrides)
    return client.post("/api/v1/sales-credit-notes", json=payload, headers=idempotency_headers())


def credit_line(invoice: dict[str, Any], quantity: str, line_index: int = 0) -> dict[str, Any]:
    return {"sales_invoice_line_id": invoice["lines"][line_index]["id"], "quantity": quantity}


def post_receipt(
    client: TestClient,
    customer_id: str,
    amount: str,
    allocations: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> Any:
    payload: dict[str, Any] = {
        "payment_type": "RECEIPT",
        "customer_id": customer_id,
        "payment_method_id": payment_method_id(client),
        "amount": amount,
    }
    if allocations is not None:
        payload["allocations"] = allocations
    payload.update(overrides)
    return client.post("/api/v1/payments", json=payload, headers=idempotency_headers())


def post_receipt_ok(client: TestClient, *args: Any, **kwargs: Any) -> dict[str, Any]:
    response = post_receipt(client, *args, **kwargs)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def receipt_alloc(invoice_id: str, amount: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {"sales_invoice_id": invoice_id, "amount": amount}
    payload.update(overrides)
    return payload


def reverse_receipt(client: TestClient, payment_id: str) -> Any:
    return client.post(
        f"/api/v1/payments/{payment_id}/reverse", json={}, headers=idempotency_headers()
    )


def customer_credits(client: TestClient, customer_id: str) -> list[dict[str, Any]]:
    response = client.get(
        "/api/v1/party-credits", params={"customer_id": customer_id, "status": "OPEN"}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return list(body["data"])


def post_write_off(client: TestClient, invoice_id: str, amount: str, **overrides: Any) -> Any:
    payload: dict[str, Any] = {
        "amount": amount,
        "reason_code": "BAD_DEBT",
        "reason_text": "Customer insolvent; balance uncollectible.",
    }
    payload.update(overrides)
    return client.post(
        f"/api/v1/sales-invoices/{invoice_id}/write-offs",
        json=payload,
        headers=idempotency_headers(),
    )


def post_write_off_ok(
    client: TestClient, invoice_id: str, amount: str, **overrides: Any
) -> dict[str, Any]:
    response = post_write_off(client, invoice_id, amount, **overrides)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def reverse_write_off(client: TestClient, allocation_id: str) -> Any:
    return client.post(
        f"/api/v1/write-offs/{allocation_id}/reverse",
        json={},
        headers=idempotency_headers(),
    )


def aging(client: TestClient) -> dict[str, Any]:
    response = client.get("/api/v1/sales-invoices/aging")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def create_return(
    client: TestClient,
    order: dict[str, Any],
    lines: list[dict[str, Any]],
    **overrides: Any,
) -> Any:
    payload: dict[str, Any] = {
        "sales_order_id": order["id"],
        "rma_reference": "RMA-2026-001",
        "reason_code": "DAMAGED",
        "lines": lines,
    }
    payload.update(overrides)
    return client.post("/api/v1/sales-returns", json=payload, headers=idempotency_headers())


def create_return_ok(
    client: TestClient, order: dict[str, Any], lines: list[dict[str, Any]], **overrides: Any
) -> dict[str, Any]:
    response = create_return(client, order, lines, **overrides)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def return_receipt_ok(
    client: TestClient, sales_return: dict[str, Any], lines: list[dict[str, Any]]
) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/sales-returns/{sales_return['id']}/record-receipt",
        json={"lines": lines},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def return_credit_ok(client: TestClient, sales_return_id: str) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/sales-returns/{sales_return_id}/issue-credit",
        json={},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def get_return(client: TestClient, sales_return_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/sales-returns/{sales_return_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


# ---------------------------------------------------------------------------
# O2C-29 source rules and O2C-30 close
# ---------------------------------------------------------------------------


def test_O2C_29_invoice_requires_dispatched_quantity(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)
    # Entered (20): no dispatched quantity exists yet.
    response = issue_invoice(
        admin_client, order, [{"sales_order_line_id": order["lines"][0]["id"], "quantity": "1"}]
    )
    assert response.status_code in (409, 422), response.text
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    # Packed (not dispatched): still not invoiceable.
    response = issue_invoice(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "1")]
    )
    assert response.status_code == 409, response.text


def test_O2C_29_quantity_invoiced_prevents_over_invoice(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    sline = shipment["lines"][0]["id"]
    issue_invoice_ok(admin_client, order, [inv_line(order, sline, "5")])
    response = issue_invoice(admin_client, order, [inv_line(order, sline, "1")])
    assert response.status_code == 422, response.text


def test_O2C_29_invoice_references_source_shipment(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert invoice["shipment_id"] == shipment["id"]
    assert invoice["shipment_ids"] == [shipment["id"]]
    assert invoice["lines"][0]["shipment_line_id"] == shipment["lines"][0]["id"]


def test_O2C_30_close_requires_fully_shipped_and_fully_invoiced(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    # Partially shipped + invoiced: not closable (90).
    order, shipment = shipped_order(admin_client, w, pick_quantity="2")
    issue_invoice_ok(admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "2")])
    after_partial = get_so(admin_client, order["id"])
    assert after_partial["status"] != 90
    # Fully shipped + fully invoiced: operationally closed (DEC-15).
    order2, shipment2 = shipped_order(admin_client, w)
    issue_invoice_ok(admin_client, order2, [inv_line(order2, shipment2["lines"][0]["id"], "5")])
    closed = get_so(admin_client, order2["id"])
    assert closed["status"] == 90
    assert dec(closed["lines"][0]["quantity_invoiced"]) == Decimal("5")


def test_O2C_31_shipped_order_cannot_be_cancelled(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, _shipment = shipped_order(admin_client, w)
    response = command(admin_client, order["id"], "cancel", {"reason": "No longer needed."})
    assert response.status_code == 409, response.text


# ---------------------------------------------------------------------------
# R2R-10/11/12/13/14/15 invoice core
# ---------------------------------------------------------------------------


def test_R2R_10_invoice_cannot_be_created_from_unshipped_order(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])  # 30 Acknowledged, nothing shipped
    response = issue_invoice(
        admin_client, order, [{"sales_order_line_id": order["lines"][0]["id"], "quantity": "1"}]
    )
    assert response.status_code == 422, response.text


def test_R2R_10_non_stock_line_invoiceable_at_acknowledgment(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order = standard_so(
        admin_client,
        w,
        lines=[line_payload(w["service_product"]["id"], quantity="2")],
    )
    acknowledge_ok(admin_client, order["id"])
    invoice = issue_invoice_ok(
        admin_client,
        order,
        [{"sales_order_line_id": order["lines"][0]["id"], "quantity": "2"}],
    )
    assert dec(invoice["grand_total"]) == Decimal("120.00")  # 2 x 50 + 20% VAT
    assert invoice["lines"][0]["shipment_line_id"] is None
    assert get_so(admin_client, order["id"])["status"] == 90


def test_R2R_11_invoice_copies_order_snapshots(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    so_line = order["lines"][0]
    line = invoice["lines"][0]
    assert dec(line["unit_price"]) == dec(so_line["unit_price"])
    assert dec(line["discount_percent"]) == dec(so_line["discount_percent"])
    assert line["vat_code_id"] == so_line["vat_code_id"]
    assert dec(line["vat_rate_pct"]) == dec(so_line["vat_rate_pct"])
    assert invoice["currency_code"] == "GBP"
    assert invoice["customer_code"] == order["customer_code"]
    assert invoice["customer_name"] == order["customer_name"]


def test_R2R_12_due_date_uses_customer_payment_terms(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client,
        order,
        [inv_line(order, shipment["lines"][0]["id"], "5")],
        document_date=date.today().isoformat(),
    )
    assert invoice["document_date"] == date.today().isoformat()
    assert invoice["due_date"] == (date.today() + timedelta(days=30)).isoformat()


def test_R2R_13_invoice_status_is_derived_from_allocations(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert invoice["status"] == "ISSUED"
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "25.00",
        allocations=[receipt_alloc(invoice["id"], "25.00")],
    )
    assert get_invoice(admin_client, invoice["id"])["status"] == "PARTIALLY_PAID"
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "35.00",
        allocations=[receipt_alloc(invoice["id"], "35.00")],
    )
    assert get_invoice(admin_client, invoice["id"])["status"] == "PAID"


def test_R2R_14_invoice_posting_debits_ar_and_credits_revenue_and_vat(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert lines["1200"] == (Decimal("60.00"), Decimal("0.00"))  # Dr AR gross
    assert lines["4100"] == (Decimal("0.00"), Decimal("50.00"))  # Cr Revenue net
    assert lines["2200"] == (Decimal("0.00"), Decimal("10.00"))  # Cr VAT Output


def test_R2R_15_invoicing_does_not_post_cogs_again(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert "5100" not in lines  # no COGS
    assert "1300" not in lines  # no Inventory movement
    cogs_journals = list(
        so_session.execute(
            select(JournalEntry).where(
                JournalEntry.source_type == "SHIPMENT",
                JournalEntry.source_id == shipment["id"],
            )
        )
        .scalars()
        .all()
    )
    assert len(cogs_journals) == 1  # COGS lives only on the shipment journal


def test_R2R_54_sales_invoice_document_and_accounting_dates_match(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert invoice["accounting_date"] == invoice["document_date"]


def test_O2C_37_sales_charge_posts_to_income_and_not_cogs(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    definition = make_charge_definition(
        admin_client, code="DEL-INV", basis="FLAT", rate="5.0000", vat_code_id=w["vat"]["id"]
    )
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    assert dec(invoice["charge_net_total"]) == Decimal("5.00")
    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert lines["4100"] == (Decimal("0.00"), Decimal("55.00"))  # revenue + charge income
    assert lines["2200"] == (Decimal("0.00"), Decimal("11.00"))
    assert "5100" not in lines and "1300" not in lines


def test_X_28_sales_invoice_copies_order_charge_once(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    definition = make_charge_definition(
        admin_client, code="DEL-ONCE", basis="FLAT", rate="5.0000", vat_code_id=w["vat"]["id"]
    )
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    sline = dispatched["lines"][0]["id"]
    first = issue_invoice_ok(admin_client, order, [inv_line(order, sline, "2")])
    assert len(first["charges"]) == 1
    assert first["charges"][0]["source_charge_id"] == order["charges"][0]["id"]
    second = issue_invoice_ok(admin_client, order, [inv_line(order, sline, "3")])
    assert second["charges"] == []


def test_X_28_sales_invoice_copies_shipment_charge(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    definition = make_charge_definition(
        admin_client,
        code="FR8-SHIP",
        basis="FLAT",
        applies_per="SHIPMENT",
        rate="7.0000",
        vat_code_id=w["vat"]["id"],
    )
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert len(dispatched["charges"]) == 1
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, dispatched["lines"][0]["id"], "5")]
    )
    assert len(invoice["charges"]) == 1
    charge = invoice["charges"][0]
    assert charge["source_shipment_charge_id"] == dispatched["charges"][0]["id"]
    assert dec(charge["amount"]) == Decimal("7.00")
    assert dec(charge["vat_amount"]) == Decimal("1.40")


# ---------------------------------------------------------------------------
# R2R-51 AR cutoff / R2R-53 cash dates
# ---------------------------------------------------------------------------


def test_R2R_51_sales_invoice_after_month_end_is_rejected(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    response = issue_invoice(
        admin_client,
        order,
        [inv_line(order, shipment["lines"][0]["id"], "5")],
        document_date=(date.today() - timedelta(days=40)).isoformat(),
    )
    assert response.status_code == 422, response.text


def test_R2R_51_sales_credit_note_after_month_end_is_rejected(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    response = issue_credit_note(
        admin_client,
        invoice["id"],
        [credit_line(invoice, "1")],
        document_date=(date.today() - timedelta(days=40)).isoformat(),
    )
    assert response.status_code == 422, response.text


def test_R2R_53_receipt_posts_while_period_is_open(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    body = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
        document_date=date.today().isoformat(),
    )
    assert body["is_late"] is False
    assert body["document_date"] == date.today().isoformat()
    assert body["accounting_date"] == body["document_date"]
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == date.today()
    assert accounting_date == date.today()


def test_R2R_53_receipt_after_period_close_posts_in_current_period_and_keeps_bank_date(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    document_date = date.today() - timedelta(days=40)
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    with Session(platform_engine) as direct:
        period = direct.execute(
            select(AccountingPeriod).where(
                AccountingPeriod.start_date <= document_date,
                AccountingPeriod.end_date >= document_date,
            )
        ).scalar_one()
        period.status = "CLOSED"
        direct.commit()
    body = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
        document_date=document_date.isoformat(),
    )
    assert body["document_date"] == document_date.isoformat()
    assert body["accounting_date"] == date.today().isoformat()
    assert body["is_late"] is True
    doc_date, accounting_date = journal_dates(platform_engine, body["journal_entry_id"])
    assert doc_date == document_date
    assert accounting_date == date.today()


# ---------------------------------------------------------------------------
# Void (R2R-16)
# ---------------------------------------------------------------------------


def test_R2R_16_void_posts_reversal_and_excludes_from_vat_and_aging(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert dec(aging(admin_client)["grand_total_open"]) == Decimal("60.00")
    response = admin_client.post(
        f"/api/v1/sales-invoices/{invoice['id']}/void",
        json={"reason": "Wrong price."},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    voided = response.json()
    assert voided["status"] == "VOID"
    assert voided["reversal_journal_entry_id"] is not None
    reversal = journal_map(platform_engine, voided["reversal_journal_entry_id"])
    assert reversal["1200"] == (Decimal("0.00"), Decimal("60.00"))  # Cr AR mirror
    assert dec(aging(admin_client)["grand_total_open"]) == Decimal("0.00")
    assert dec(get_so(admin_client, order["id"])["lines"][0]["quantity_invoiced"]) == Decimal("0")
    # The original remains visible for audit.
    assert get_invoice(admin_client, invoice["id"])["status"] == "VOID"


# ---------------------------------------------------------------------------
# Credit notes (R2R-17/18/19, O2C-35)
# ---------------------------------------------------------------------------


def test_R2R_17_credit_note_posting_reverses_revenue_vat_and_ar(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "5")])
    assert response.status_code == 201, response.text
    credit = response.json()
    assert credit["invoice_type"] == "CREDIT_NOTE"
    assert credit["original_invoice_id"] == invoice["id"]
    lines = journal_map(platform_engine, credit["journal_entry_id"])
    assert lines["4100"] == (Decimal("50.00"), Decimal("0.00"))  # Dr Revenue
    assert lines["2200"] == (Decimal("10.00"), Decimal("0.00"))  # Dr VAT Output
    assert lines["1200"] == (Decimal("0.00"), Decimal("60.00"))  # Cr AR


def test_O2C_35_credit_note_cannot_exceed_remaining_creditable(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "6")])
    assert response.status_code == 422, response.text


def test_R2R_18_credit_note_applies_to_invoice_then_customer_credit(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "50.00",
        allocations=[receipt_alloc(invoice["id"], "50.00")],
    )
    response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "5")])
    assert response.status_code == 201, response.text
    credit = response.json()
    # Open balance was 10: applied first to the invoice, excess to credit.
    assert dec(credit["applied_amount"]) == Decimal("10.00")
    assert dec(credit["unapplied_amount"]) == Decimal("50.00")
    assert credit["party_credit_id"] is not None
    assert get_invoice(admin_client, invoice["id"])["status"] == "PAID"
    credits = customer_credits(admin_client, w["customer"]["id"])
    assert len(credits) == 1
    assert dec(credits[0]["amount"]) == Decimal("50.00")


def test_R2R_19_credit_note_hits_vat_in_issue_period(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    FiscalCalendarService(so_session).generate_fiscal_year(actor="system", today=date(2026, 11, 20))
    so_session.commit()
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    service = SalesInvoiceService(so_session)
    november = service.issue(
        "admin",
        sales_order_id=uuid.UUID(order["id"]),
        lines=[
            SalesInvoiceLineInput(
                sales_order_line_id=uuid.UUID(order["lines"][0]["id"]),
                quantity=Decimal("5"),
                shipment_line_id=uuid.UUID(shipment["lines"][0]["id"]),
            )
        ],
        document_date=date(2026, 11, 20),
        today=date(2026, 11, 20),
    )
    december = service.issue_credit_note(
        "admin",
        original_invoice_id=november.id,
        lines=[
            CreditNoteLineInput(sales_invoice_line_id=november.lines[0].id, quantity=Decimal("5"))
        ],
        document_date=date(2026, 12, 5),
        today=date(2026, 12, 5),
    )
    so_session.commit()
    _doc, accounting = journal_dates(platform_engine, str(december.journal_entry_id))
    assert accounting == date(2026, 12, 5)  # VAT relief lands in issue period
    assert december.journal_entry_id is not None
    lines = journal_map(platform_engine, str(december.journal_entry_id))
    assert lines["2200"] == (Decimal("10.00"), Decimal("0.00"))


# ---------------------------------------------------------------------------
# Receipts (R2R-32/33/34)
# ---------------------------------------------------------------------------


def test_R2R_32_receipt_allocation_updates_invoice_status(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    body = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
    )
    assert body["payment_type"] == "RECEIPT"
    assert body["party_type"] == "CUSTOMER"
    assert get_invoice(admin_client, invoice["id"])["status"] == "PAID"
    lines = journal_map(platform_engine, body["journal_entry_id"])
    assert lines["1100"] == (Decimal("60.00"), Decimal("0.00"))  # Dr Bank
    assert lines["1200"] == (Decimal("0.00"), Decimal("60.00"))  # Cr AR


def test_R2R_33_receipt_reversal_reopens_invoice(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    receipt = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
    )
    assert get_invoice(admin_client, invoice["id"])["status"] == "PAID"
    response = reverse_receipt(admin_client, receipt["id"])
    assert response.status_code == 200, response.text
    assert get_invoice(admin_client, invoice["id"])["status"] == "ISSUED"
    fetched = admin_client.get(f"/api/v1/payments/{receipt['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["allocations"][0]["status"] == "REVERSED"


def test_R2R_34_unapplied_receipt_is_customer_credit(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    body = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "75.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
        is_prepayment=True,
    )
    assert dec(body["unallocated_amount"]) == Decimal("15.00")
    assert body["party_credit_id"] is not None
    credits = customer_credits(admin_client, w["customer"]["id"])
    assert len(credits) == 1
    assert dec(credits[0]["amount"]) == Decimal("15.00")
    assert credits[0]["party_type"] == "CUSTOMER"


# ---------------------------------------------------------------------------
# Write-offs (R2R-82/83)
# ---------------------------------------------------------------------------


def test_R2R_82_write_off_posts_journal_from_ar_to_company_account(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    allocation = post_write_off_ok(admin_client, invoice["id"], "60.00")
    assert allocation["write_off_account_id"] is not None
    lines = journal_map(platform_engine, allocation["journal_entry_id"])
    assert lines["5620"] == (Decimal("60.00"), Decimal("0.00"))  # Dr WRITE_OFF
    assert lines["1200"] == (Decimal("0.00"), Decimal("60.00"))  # Cr AR


def test_R2R_82_write_off_requires_reason_and_permission(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    missing_reason = post_write_off(admin_client, invoice["id"], "10.00", reason_text="")
    assert missing_reason.status_code == 422, missing_reason.text
    create_user(
        so_session,
        login="nowriteoff",
        password=PASSWORD,
        permission_codes=["dashboard:view", "sales:invoice:view"],
    )
    sign_in(admin_client, platform_engine, "nowriteoff", PASSWORD)
    denied = post_write_off(admin_client, invoice["id"], "10.00")
    assert denied.status_code == 403, denied.text


def test_R2R_82_write_off_cannot_exceed_open_balance(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    response = post_write_off(admin_client, invoice["id"], "60.01")
    assert response.status_code == 422, response.text


def test_R2R_82_write_off_reversal_unallocates_and_reopens(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    allocation = post_write_off_ok(admin_client, invoice["id"], "60.00")
    assert get_invoice(admin_client, invoice["id"])["status"] == "WRITTEN_OFF"
    response = reverse_write_off(admin_client, allocation["id"])
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "REVERSED"
    reopened = get_invoice(admin_client, invoice["id"])
    assert reopened["status"] == "ISSUED"
    assert dec(reopened["open_balance"]) == Decimal("60.00")


def test_R2R_82_write_off_does_not_reclaim_vat(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    allocation = post_write_off_ok(admin_client, invoice["id"], "60.00")
    lines = journal_map(platform_engine, allocation["journal_entry_id"])
    assert set(lines) == {"5620", "1200"}  # gross only; no VAT Output relief


def test_R2R_83_full_write_off_sets_written_off(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    post_write_off_ok(admin_client, invoice["id"], "60.00")
    assert get_invoice(admin_client, invoice["id"])["status"] == "WRITTEN_OFF"


def test_R2R_83_partial_write_off_keeps_invoice_open(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    post_write_off_ok(admin_client, invoice["id"], "25.00")
    after = get_invoice(admin_client, invoice["id"])
    assert after["status"] == "PARTIALLY_PAID"
    assert dec(after["open_balance"]) == Decimal("35.00")


def test_R2R_83_written_off_balance_leaves_aged_debt(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert dec(aging(admin_client)["grand_total_open"]) == Decimal("60.00")
    post_write_off_ok(admin_client, invoice["id"], "60.00")
    assert dec(aging(admin_client)["grand_total_open"]) == Decimal("0.00")


# ---------------------------------------------------------------------------
# Returns (O2C-33/34/36, R2R-20/49, X-27)
# ---------------------------------------------------------------------------


def test_O2C_33_return_requires_rma_reason_and_disposition(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    line = {
        "sales_order_line_id": order["lines"][0]["id"],
        "sales_invoice_line_id": invoice["lines"][0]["id"],
        "shipment_line_id": shipment["lines"][0]["id"],
        "quantity": "1",
        "is_stocked": True,
    }
    assert create_return(admin_client, order, [line]).status_code == 422  # no disposition
    assert (
        create_return(
            admin_client, order, [{**line, "disposition": "RESTOCK"}], rma_reference=""
        ).status_code
        == 422
    )
    assert (
        create_return(
            admin_client, order, [{**line, "disposition": "RESTOCK"}], reason_code=""
        ).status_code
        == 422
    )


def test_O2C_34_return_creates_stock_in_and_credit_note(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert on_hand_at(so_session, w) == Decimal("5")
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "2",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    received = return_receipt_ok(
        admin_client,
        sales_return,
        [
            {
                "sales_return_line_id": sales_return["lines"][0]["id"],
                "location_id": w["loc_a"]["id"],
            }
        ],
    )
    assert received["stock_document_id"] is not None
    assert on_hand_at(so_session, w) == Decimal("7")
    credited = return_credit_ok(admin_client, sales_return["id"])
    assert credited["status"] == "COMPLETE"
    assert credited["credit_note_id"] is not None
    credit = get_invoice(admin_client, credited["credit_note_id"])
    assert dec(credit["grand_total"]) == Decimal("24.00")


def test_O2C_36_traceable_return_records_lot_or_serial(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    lot_product = make_product(
        admin_client,
        sku="LOT-RET-1",
        vat_code_id=w["vat"]["id"],
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
        retail_price="10.0000",
    )
    link = admin_client.post(
        "/api/v1/product-warehouses",
        json={"product_id": lot_product["id"], "warehouse_id": w["warehouse"]["id"]},
        headers=idempotency_headers(),
    )
    assert link.status_code == 201, link.text
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=lot_product["id"],
        lot_number="LOT-RET-A",
        expiry_date="2028-01-01",
    )
    order, shipment = shipped_order(
        admin_client, w, quantity="2", stock_quantity="0", product_id=lot_product["id"]
    )
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "2")]
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    line = sales_return["lines"][0]
    assert line["lot_number"] == "LOT-RET-A"
    received = return_receipt_ok(
        admin_client,
        sales_return,
        [{"sales_return_line_id": line["id"], "location_id": w["loc_a"]["id"]}],
    )
    assert received["lines"][0]["lot_number"] == "LOT-RET-A"


def test_R2R_20_return_requires_both_stock_and_credit(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    credited_first = return_credit_ok(admin_client, sales_return["id"])
    assert credited_first["status"] == "CREDITED"
    assert credited_first["is_complete"] is False
    received = return_receipt_ok(
        admin_client,
        sales_return,
        [
            {
                "sales_return_line_id": sales_return["lines"][0]["id"],
                "location_id": w["loc_a"]["id"],
            }
        ],
    )
    assert received["status"] == "COMPLETE"
    assert received["is_complete"] is True


def test_R2R_49_restocked_return_uses_original_cogs_or_writes_off(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w, unit_cost="3.0000")
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "2",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    received = return_receipt_ok(
        admin_client,
        sales_return,
        [
            {
                "sales_return_line_id": sales_return["lines"][0]["id"],
                "location_id": w["loc_a"]["id"],
            }
        ],
    )
    assert dec(received["lines"][0]["unit_cost"]) == Decimal("3.0000")
    lines = journal_map(platform_engine, received["stock_journal_entry_id"])
    assert lines["1300"] == (Decimal("6.00"), Decimal("0.00"))  # Dr Inventory @ orig COGS
    assert lines["5100"] == (Decimal("0.00"), Decimal("6.00"))  # Cr COGS

    # SCRAP: cost stays written off in COGS; nothing restocks, no journal.
    scrap = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": True,
                "disposition": "SCRAP",
            }
        ],
        rma_reference="RMA-SCRAP-1",
    )
    on_hand_before = on_hand_at(so_session, w)
    credited = return_credit_ok(admin_client, scrap["id"])
    assert credited["status"] == "COMPLETE"  # scrap completes on credit alone
    assert credited["stock_document_id"] is None
    on_hand_after = on_hand_at(so_session, w)
    assert on_hand_after == on_hand_before


def test_X_27_credit_note_and_return_lines_reference_original_lines(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    credit_response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert credit_response.status_code == 201, credit_response.text
    credit = credit_response.json()
    assert credit["lines"][0]["original_invoice_line_id"] == invoice["lines"][0]["id"]
    assert credit["lines"][0]["sales_order_line_id"] == order["lines"][0]["id"]

    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": True,
                "disposition": "RESTOCK",
            }
        ],
    )
    line = sales_return["lines"][0]
    assert line["sales_invoice_line_id"] == invoice["lines"][0]["id"]
    assert line["shipment_line_id"] == shipment["lines"][0]["id"]
    assert line["sales_order_line_id"] == order["lines"][0]["id"]


# ---------------------------------------------------------------------------
# GLD-05 AR control + aging
# ---------------------------------------------------------------------------


def _customer_ar_rule(session: Session, customer_id: str, code: str = "1219") -> str:
    account = Account(
        code=code,
        name="Accounts Receivable (customer)",
        account_type="ASSET",
        parent_id=None,
        is_header=False,
        is_control=True,
        is_system=False,
        is_active=True,
        created_by="system",
        updated_by="system",
    )
    session.add(account)
    session.flush()
    session.add(
        AccountDeterminationRule(
            transaction_type="GENERIC",
            role="AR_CONTROL",
            customer_id=uuid.UUID(customer_id),
            account_id=account.id,
            priority=10,
            is_active=True,
            created_by="system",
            updated_by="system",
        )
    )
    session.commit()
    return str(account.id)


def test_GLD_05_ar_control_comes_from_customer_and_is_snapshotted(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    special_account_id = _customer_ar_rule(so_session, w["customer"]["id"])
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert invoice["ar_control_account_id"] == special_account_id
    lines = journal_map(platform_engine, invoice["journal_entry_id"])
    assert lines["1219"] == (Decimal("60.00"), Decimal("0.00"))


def test_GLD_05_aging_groups_by_control_account(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    # Second customer with its own AR control account.
    other = make_customer(
        admin_client,
        code="CUS-AR2",
        vat_code_id=w["vat"]["id"],
        payment_term_id=w["term"]["id"],
        credit_limit="100000.0000",
        address_line1="2 Low Street",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    special_account_id = _customer_ar_rule(so_session, other["id"], code="1229")
    order2, shipment2 = shipped_order(admin_client, w, customer_id=other["id"])
    invoice2 = issue_invoice_ok(
        admin_client, order2, [inv_line(order2, shipment2["lines"][0]["id"], "5")]
    )

    report = aging(admin_client)
    by_account = {group["ar_control_account_id"]: group for group in report["groups"]}
    assert set(by_account) == {invoice["ar_control_account_id"], special_account_id}
    assert dec(by_account[invoice["ar_control_account_id"]]["total_open"]) == Decimal("60.00")
    assert dec(by_account[special_account_id]["total_open"]) == Decimal("60.00")
    customer_group = by_account[special_account_id]["customers"][0]
    assert customer_group["customer_id"] == other["id"]
    assert customer_group["invoices"][0]["document_number"] == invoice2["document_number"]
    assert dec(report["grand_total_open"]) == Decimal("120.00")


# ---------------------------------------------------------------------------
# Extras
# ---------------------------------------------------------------------------


def test_mixed_stock_and_non_stock_lines_share_one_invoice(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["service_product"]["id"], quantity="2"),
        ],
    )
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    invoice = issue_invoice_ok(
        admin_client,
        order,
        [
            inv_line(order, dispatched["lines"][0]["id"], "5", line_index=0),
            {"sales_order_line_id": order["lines"][1]["id"], "quantity": "2"},
        ],
    )
    assert len(invoice["lines"]) == 2
    assert dec(invoice["grand_total"]) == Decimal("180.00")  # 60 + 120


def test_partial_shipment_invoiced_twice_cumulatively(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment1 = shipped_order(admin_client, w, pick_quantity="2")
    issue_invoice_ok(admin_client, order, [inv_line(order, shipment1["lines"][0]["id"], "2")])
    assert get_so(admin_client, order["id"])["status"] != 90
    allocate_ok(admin_client, order["id"])
    shipment2 = create_shipment_ok(admin_client, order["id"])[0]
    dispatched2 = dispatch_ok(admin_client, shipment2["id"], {"carrier": "DPD"})
    issue_invoice_ok(admin_client, order, [inv_line(order, dispatched2["lines"][0]["id"], "3")])
    closed = get_so(admin_client, order["id"])
    assert dec(closed["lines"][0]["quantity_invoiced"]) == Decimal("5")
    assert closed["status"] == 90


def test_overpayment_credit_then_credit_sourced_allocation_settles_invoice(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order1, shipment1 = shipped_order(admin_client, w)
    inv1 = issue_invoice_ok(
        admin_client, order1, [inv_line(order1, shipment1["lines"][0]["id"], "5")]
    )
    order2, shipment2 = shipped_order(admin_client, w)
    inv2 = issue_invoice_ok(
        admin_client, order2, [inv_line(order2, shipment2["lines"][0]["id"], "5")]
    )
    first = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "100.00",
        allocations=[receipt_alloc(inv1["id"], "60.00")],
        is_prepayment=True,
    )
    assert dec(first["unallocated_amount"]) == Decimal("40.00")
    credit_id = first["party_credit_id"]
    second = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "20.00",
        allocations=[
            receipt_alloc(inv2["id"], "20.00"),
            receipt_alloc(inv2["id"], "40.00", party_credit_id=credit_id),
        ],
    )
    assert get_invoice(admin_client, inv2["id"])["status"] == "PAID"
    lines = journal_map(platform_engine, second["journal_entry_id"])
    assert lines["1100"] == (Decimal("20.00"), Decimal("0.00"))
    assert lines["1200"] == (Decimal("0.00"), Decimal("20.00"))


def test_invoice_receipt_allocations_include_credit_funded_receipt_and_remainder(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    receipt = post_receipt_ok(admin_client, w["customer"]["id"], "50.00", is_prepayment=True)
    credit_id = receipt["party_credit_id"]
    assert credit_id is not None
    applied = admin_client.post(
        f"/api/v1/party-credits/{credit_id}/apply",
        json={"sales_invoice_id": invoice["id"], "amount": "20.00"},
        headers=idempotency_headers(),
    )
    assert applied.status_code == 200, applied.text

    fetched = get_invoice(admin_client, invoice["id"])
    assert fetched["status"] == "PARTIALLY_PAID"
    assert dec(fetched["open_balance"]) == Decimal("40.00")
    rows = fetched["receipt_allocations"]
    assert len(rows) == 1
    row = rows[0]
    assert set(row) == {
        "id",
        "source_payment_id",
        "source_document_number",
        "party_credit_id",
        "source_type",
        "amount",
        "status",
        "receipt_amount",
        "receipt_unallocated_amount",
    }
    assert uuid.UUID(row["id"])
    assert row["source_payment_id"] == receipt["id"]
    assert row["source_document_number"] == receipt["document_number"]
    assert row["party_credit_id"] == credit_id
    assert row["source_type"] == "PARTY_CREDIT"
    assert dec(row["amount"]) == Decimal("20.00")
    assert row["status"] == "ACTIVE"
    assert dec(row["receipt_amount"]) == Decimal("50.00")
    assert dec(row["receipt_unallocated_amount"]) == Decimal("30.00")


def test_invoice_receipt_allocations_include_cash_receipt_and_remainder(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    receipt = post_receipt_ok(
        admin_client,
        w["customer"]["id"],
        "30.00",
        allocations=[receipt_alloc(invoice["id"], "20.00")],
    )

    fetched = get_invoice(admin_client, invoice["id"])
    assert fetched["status"] == "PARTIALLY_PAID"
    rows = fetched["receipt_allocations"]
    assert len(rows) == 1
    row = rows[0]
    assert row["source_payment_id"] == receipt["id"]
    assert row["source_document_number"] == receipt["document_number"]
    assert row["party_credit_id"] is None
    assert row["source_type"] == "CASH"
    assert dec(row["amount"]) == Decimal("20.00")
    assert row["status"] == "ACTIVE"
    assert dec(row["receipt_amount"]) == Decimal("30.00")
    assert dec(row["receipt_unallocated_amount"]) == Decimal("10.00")


def test_credit_exposure_port_blocks_acknowledgment_on_real_unpaid_balances(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    customer = make_customer(
        admin_client,
        code="CUS-LIM",
        vat_code_id=w["vat"]["id"],
        payment_term_id=w["term"]["id"],
        credit_limit="100.0000",
        address_line1="3 Limit Lane",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    order1, shipment1 = shipped_order(admin_client, w, customer_id=customer["id"])
    invoice = issue_invoice_ok(
        admin_client, order1, [inv_line(order1, shipment1["lines"][0]["id"], "5")]
    )
    # Unpaid 60 + candidate 60 = 120 > limit 100: acknowledgment blocks.
    order2 = standard_so(admin_client, w, customer_id=customer["id"])
    blocked = command(admin_client, order2["id"], "acknowledge")
    assert blocked.status_code == 409, blocked.text
    post_receipt_ok(
        admin_client,
        customer["id"],
        "60.00",
        allocations=[receipt_alloc(invoice["id"], "60.00")],
    )
    allowed = command(admin_client, order2["id"], "acknowledge")
    assert allowed.status_code == 200, allowed.text


def test_credit_warn_only_unchanged_with_real_balances(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    customer = make_customer(
        admin_client,
        code="CUS-WARN",
        vat_code_id=w["vat"]["id"],
        payment_term_id=w["term"]["id"],
        credit_limit="10.0000",
        credit_warn_only=True,
        address_line1="4 Warn Way",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    order = standard_so(admin_client, w, customer_id=customer["id"])
    response = command(admin_client, order["id"], "acknowledge")
    assert response.status_code == 200, response.text
    assert get_so(admin_client, order["id"])["status"] == 30


def test_quarantine_return_receives_into_chosen_location(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": True,
                "disposition": "QUARANTINE",
            }
        ],
    )
    received = return_receipt_ok(
        admin_client,
        sales_return,
        [
            {
                "sales_return_line_id": sales_return["lines"][0]["id"],
                "location_id": w["loc_b"]["id"],
            }
        ],
    )
    assert received["stock_document_id"] is not None
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_b"]["id"])
    assert balance is not None
    assert dec(balance.on_hand) == Decimal("1")


def test_non_stocked_rma_completes_on_credit_alone(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order = standard_so(
        admin_client,
        w,
        lines=[line_payload(w["service_product"]["id"], quantity="2")],
    )
    acknowledge_ok(admin_client, order["id"])
    invoice = issue_invoice_ok(
        admin_client,
        order,
        [{"sales_order_line_id": order["lines"][0]["id"], "quantity": "2"}],
    )
    sales_return = create_return_ok(
        admin_client,
        order,
        [
            {
                "sales_order_line_id": order["lines"][0]["id"],
                "sales_invoice_line_id": invoice["lines"][0]["id"],
                "quantity": "1",
                "is_stocked": False,
            }
        ],
    )
    assert sales_return["requires_stock_receipt"] is False
    credited = return_credit_ok(admin_client, sales_return["id"])
    assert credited["status"] == "COMPLETE"
    assert credited["is_complete"] is True


def test_cumulative_creditable_across_two_credit_notes(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    assert (
        issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "2")]).status_code
        == 201
    )
    assert (
        issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "3")]).status_code
        == 201
    )
    assert (
        issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")]).status_code
        == 422
    )


def test_void_frees_order_charge_for_recopy(admin_client: TestClient, so_session: Session) -> None:
    w = sales_world(admin_client, so_session)
    definition = make_charge_definition(
        admin_client, code="DEL-VOID", basis="FLAT", rate="5.0000", vat_code_id=w["vat"]["id"]
    )
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    sline = dispatched["lines"][0]["id"]
    first = issue_invoice_ok(admin_client, order, [inv_line(order, sline, "2")])
    assert len(first["charges"]) == 1
    void_response = admin_client.post(
        f"/api/v1/sales-invoices/{first['id']}/void",
        json={},
        headers=idempotency_headers(),
    )
    assert void_response.status_code == 200, void_response.text
    second = issue_invoice_ok(admin_client, order, [inv_line(order, sline, "2")])
    assert len(second["charges"]) == 1


def test_sales_invoice_permission_denials_per_scope_family(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    create_user(
        so_session,
        login="invviewer",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "sales:invoice:view",
            "sales:return:view",
            "partners:payment-method:view",
        ],
    )
    sign_in(admin_client, platform_engine, "invviewer", PASSWORD)
    assert admin_client.get(f"/api/v1/sales-invoices/{invoice['id']}").status_code == 200
    assert (
        issue_invoice(
            admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "1")]
        ).status_code
        == 403
    )
    assert (
        admin_client.post(
            f"/api/v1/sales-invoices/{invoice['id']}/void",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert post_write_off(admin_client, invoice["id"], "10.00").status_code == 403
    assert (
        issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")]).status_code
        == 403
    )
    assert (
        create_return(
            admin_client,
            order,
            [
                {
                    "sales_order_line_id": order["lines"][0]["id"],
                    "quantity": "1",
                    "is_stocked": False,
                }
            ],
        ).status_code
        == 403
    )
    # No finance:receipt:post — receipts denied even though payments exist.
    assert (
        post_receipt(
            admin_client,
            w["customer"]["id"],
            "60.00",
            allocations=[receipt_alloc(invoice["id"], "60.00")],
        ).status_code
        == 403
    )


def test_receipt_permission_split_keeps_ap_behavior(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    # AP-only user: PAYMENT posting keeps purchasing scopes; RECEIPT denied.
    create_user(
        so_session,
        login="aponly",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "purchasing:payment:view",
            "purchasing:payment:create",
            "purchasing:payment:reverse",
            "partners:payment-method:view",
        ],
    )
    sign_in(admin_client, platform_engine, "aponly", PASSWORD)
    assert (
        post_receipt(
            admin_client,
            w["customer"]["id"],
            "60.00",
            allocations=[receipt_alloc(invoice["id"], "60.00")],
        ).status_code
        == 403
    )
    supplier_response = admin_client.post(
        "/api/v1/payments",
        json={
            "supplier_id": str(uuid.uuid4()),
            "payment_method_id": payment_method_id(admin_client),
            "amount": "1.00",
        },
        headers=idempotency_headers(),
    )
    # Permission passed (422 on the unknown supplier, not 403).
    assert supplier_response.status_code == 422, supplier_response.text
    # Receipt-only user: RECEIPT allowed, PAYMENT denied.
    create_user(
        so_session,
        login="receipter",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "finance:receipt:view",
            "finance:receipt:post",
            "partners:payment-method:view",
        ],
    )
    sign_in(admin_client, platform_engine, "receipter", PASSWORD)
    assert (
        post_receipt(
            admin_client,
            w["customer"]["id"],
            "60.00",
            allocations=[receipt_alloc(invoice["id"], "60.00")],
        ).status_code
        == 201
    )
    assert (
        admin_client.post(
            "/api/v1/payments",
            json={
                "supplier_id": str(uuid.uuid4()),
                "payment_method_id": payment_method_id(admin_client),
                "amount": "1.00",
            },
            headers=idempotency_headers(),
        ).status_code
        == 403
    )


def test_sales_invoice_list_and_detail_shapes(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    listing = admin_client.get(
        "/api/v1/sales-invoices", params={"customer_id": w["customer"]["id"]}
    )
    assert listing.status_code == 200, listing.text
    rows = listing.json()["data"]
    assert len(rows) == 1
    assert dec(rows[0]["open_balance"]) == Decimal("60.00")
    fetched = so_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert fetched is not None
    assert dec(fetched.grand_total) == Decimal("60.00")
    customer = so_session.get(Customer, uuid.UUID(w["customer"]["id"]))
    assert customer is not None
