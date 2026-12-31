"""Operational reports + dashboard tests (feature 21, chunk 3).

Valuation/position/dormant/SO-fulfilment fixtures seed balances, links
and orders directly (the planning-test patterns); PO status, supplier
performance, purchase analysis and dashboard receipts run through the
real PO/GRN/invoice/return flows. Sales analysis and the dashboard aged
ties reuse the direct-document seeding from the aged/VAT tests.
"""

from __future__ import annotations

import calendar
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.inventory.stock.models import InventoryBalance, StockDocument, StockLog
from app.domains.platform.models import AuditEvent
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.warehouse.models import ProductWarehouse
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_product_category,
    create_supplier,
    create_uom,
    create_warehouse,
    ensure_product_type,
)
from app.tests.planning.helpers import (
    insert_sales_order,
    link_product,
    make_location,
    make_product_warehouse,
    set_balance,
    set_on_order,
)
from app.tests.purchasing.test_payments_returns import (
    post_return_ok,
    recorded_invoice,
    return_payload,
)
from app.tests.purchasing.test_purchase_invoices import (
    inv_line,
    invoice_payload,
    invoice_world,
    post_invoice_ok,
)
from app.tests.purchasing.test_purchase_orders import (
    PASSWORD as PO_PASSWORD,
)
from app.tests.purchasing.test_purchase_orders import (
    command as po_command,
)
from app.tests.purchasing.test_purchase_orders import (
    dec,
    get_po,
    line_payload,
    standard_po,
)
from app.tests.purchasing.test_receiving import (
    confirmed_po,
    payload_for,
    post_receipt_ok,
    receipt_line,
    receiving_world,
)
from app.tests.reporting.test_aged_vat import (
    _insert_purchase_invoice,
    _insert_sales_invoice,
    _parents,
)
from app.tests.stock.test_stock_engine import post_in

VALUATION_URL = "/api/v1/reports/operational/inventory-valuation"
POSITION_URL = "/api/v1/reports/operational/stock-position"
DORMANT_URL = "/api/v1/reports/operational/dormant-stock"
PO_STATUS_URL = "/api/v1/reports/operational/purchase-order-status"
SO_URL = "/api/v1/reports/operational/sales-order-fulfilment"
SUPPLIER_PERF_URL = "/api/v1/reports/operational/supplier-performance"
SALES_ANALYSIS_URL = "/api/v1/reports/operational/sales-analysis"
PURCHASE_ANALYSIS_URL = "/api/v1/reports/operational/purchase-analysis"
DASHBOARD_URL = "/api/v1/reports/dashboard"
AR_URL = "/api/v1/reports/financial/aged-receivables"


def _get(client: TestClient, url: str, **params: Any) -> dict[str, Any]:
    response = client.get(url, params=params)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _get_status(client: TestClient, url: str, **params: Any) -> Any:
    return client.get(url, params=params)


def _set_wac(session: Session, product_id: str, wac: str) -> None:
    product = session.get(Product, uuid.UUID(product_id))
    assert product is not None
    product.wac = Decimal(wac)
    session.commit()
    session.expire_all()


def _add_balance(session: Session, *, product_id: str, location_id: str, on_hand: str) -> None:
    session.add(
        InventoryBalance(
            product_id=uuid.UUID(product_id),
            location_id=uuid.UUID(location_id),
            on_hand=Decimal(on_hand),
            allocated=Decimal("0"),
            version=1,
            created_by="system",
            updated_by="system",
        )
    )
    session.flush()


def _no_report_audits(session: Session) -> None:
    session.expire_all()
    rows = list(
        session.execute(select(AuditEvent).where(AuditEvent.entity_type == "report"))
        .scalars()
        .all()
    )
    assert rows == [], [row.action for row in rows]


# ---------------------------------------------------------------------------
# R2R-43 inventory valuation
# ---------------------------------------------------------------------------


def _valuation_world(
    client: TestClient, session: Session
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    uom = create_uom(client)
    cat_a = create_product_category(client, code="VAL-A", name="Valuation A")
    cat_b = create_product_category(client, code="VAL-B", name="Valuation B")
    type_code = ensure_product_type(client, code="STANDARD")["code"]
    product_a = create_product(
        client, uom_id=uom["id"], sku="VAL-A-001", category_code=cat_a["code"], type_code=type_code
    )
    product_b = create_product(
        client, uom_id=uom["id"], sku="VAL-B-001", category_code=cat_b["code"], type_code=type_code
    )
    warehouse = create_warehouse(client, code="WH-VAL")
    location = create_location(client, warehouse_id=warehouse["id"])
    _set_wac(session, product_a["id"], "2.505")
    _set_wac(session, product_b["id"], "3.335")
    return product_a, product_b, {"warehouse": warehouse, "location": location, "uom": uom}


def test_R2R_43_inventory_valuation_uses_on_hand_times_wac(
    admin_client: TestClient, reporting_session: Session
) -> None:
    product_a, product_b, w = _valuation_world(admin_client, reporting_session)
    _add_balance(
        reporting_session,
        product_id=product_a["id"],
        location_id=w["location"]["id"],
        on_hand="10",
    )
    _add_balance(
        reporting_session,
        product_id=product_b["id"],
        location_id=w["location"]["id"],
        on_hand="3",
    )
    reporting_session.commit()

    body = _get(admin_client, VALUATION_URL)
    assert body["meta"]["semantics"] == "CURRENT"
    assert body["meta"]["as_of"] == date.today().isoformat()
    rows = {row["product_code"]: row for row in body["data"]}
    assert dec(rows["VAL-A-001"]["value"]) == Decimal("25.05")  # 10 x 2.505
    # 3 x 3.335 = 10.005 -> ROUND_HALF_UP per row = 10.01
    assert dec(rows["VAL-B-001"]["value"]) == Decimal("10.01")
    assert rows["VAL-A-001"]["is_negative"] is False
    assert dec(body["totals"]["total_value"]) == Decimal("35.06")
    assert dec(body["totals"]["positive_value_total"]) == Decimal("35.06")
    assert dec(body["totals"]["negative_value_total"]) == Decimal("0.00")
    assert body["pagination"]["total"] == 2

    # Category filter narrows rows and totals to the filtered set.
    cat_a_code = rows["VAL-A-001"]["category_code"]
    filtered = _get(admin_client, VALUATION_URL, category_code=cat_a_code)
    assert [row["product_code"] for row in filtered["data"]] == ["VAL-A-001"]
    assert dec(filtered["totals"]["total_value"]) == Decimal("25.05")
    _no_report_audits(reporting_session)


def test_R2R_43_negative_valuation_is_called_out(
    admin_client: TestClient, reporting_session: Session
) -> None:
    product_a, product_b, w = _valuation_world(admin_client, reporting_session)
    _add_balance(
        reporting_session,
        product_id=product_a["id"],
        location_id=w["location"]["id"],
        on_hand="10",
    )
    _add_balance(
        reporting_session,
        product_id=product_b["id"],
        location_id=w["location"]["id"],
        on_hand="-4",
    )
    reporting_session.commit()

    body = _get(admin_client, VALUATION_URL)
    rows = {row["product_code"]: row for row in body["data"]}
    assert rows["VAL-B-001"]["is_negative"] is True
    assert dec(rows["VAL-B-001"]["value"]) == Decimal("-13.34")  # -4 x 3.335
    assert dec(body["totals"]["negative_value_total"]) == Decimal("-13.34")
    assert dec(body["totals"]["positive_value_total"]) == Decimal("25.05")
    assert dec(body["totals"]["total_value"]) == Decimal("11.71")


# ---------------------------------------------------------------------------
# P2I-15 stock position
# ---------------------------------------------------------------------------


def test_P2I_15_stock_report_shows_all_quantities_separately(
    admin_client: TestClient, reporting_session: Session
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I15", code="WH-P2I15"
    )
    other_product, _ = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I15-B", code="WH-P2I15-B"
    )
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    link_product(admin_client, product_id=other_product["id"], warehouse_id=warehouse["id"])
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    set_balance(
        reporting_session, product_id=product["id"], location_id=location["id"], on_hand="10"
    )
    insert_sales_order(
        reporting_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="20",
        allocated_entered="3",
        allocation_stock="3",
    )
    set_on_order(reporting_session, link_id=link["id"], quantity="5")
    link_row = reporting_session.get(ProductWarehouse, uuid.UUID(link["id"]))
    assert link_row is not None
    link_row.reorder_point = Decimal("20")
    reporting_session.commit()
    reporting_session.expire_all()

    body = _get(admin_client, POSITION_URL, warehouse_id=warehouse["id"], product_id=product["id"])
    assert body["pagination"]["total"] == 1
    row = body["data"][0]
    assert dec(row["sellable_on_hand"]) == Decimal("10")
    assert dec(row["allocated"]) == Decimal("3")
    assert dec(row["available"]) == Decimal("7")
    assert dec(row["backordered"]) == Decimal("17")  # 20 ordered - 3 allocated
    assert dec(row["committed"]) == Decimal("20")  # allocated + backordered
    assert dec(row["on_order"]) == Decimal("5")
    assert dec(row["inventory_position"]) == Decimal("12")  # available + on order
    assert dec(row["projected"]) == Decimal("12")
    assert dec(row["effective_reorder_point"]) == Decimal("20")
    assert row["rop_flags"] == []
    assert row["below_rop"] is True

    # The other link has no reorder point: null ROP, flag present, not below.
    other = _get(admin_client, POSITION_URL, product_id=other_product["id"])
    other_row = other["data"][0]
    assert other_row["effective_reorder_point"] is None
    assert other_row["rop_flags"] == ["ROP_MISSING"]
    assert other_row["below_rop"] is False

    below = _get(admin_client, POSITION_URL, below_rop="true")
    assert [r["product_code"] for r in below["data"]] == ["SKU-P2I15"]
    assert below["pagination"]["total"] == 1
    _no_report_audits(reporting_session)


# ---------------------------------------------------------------------------
# Dormant stock
# ---------------------------------------------------------------------------


def _old_movement(
    session: Session, *, product_id: str, location_id: str, warehouse_id: str, days_ago: int
) -> None:
    document = StockDocument(
        document_number=f"STI-DORM-{uuid.uuid4().hex[:8].upper()}",
        document_type="IN",
        status="POSTED",
        warehouse_id=uuid.UUID(warehouse_id),
        created_by="system",
        updated_by="system",
    )
    session.add(document)
    session.flush()
    session.add(
        StockLog(
            product_id=uuid.UUID(product_id),
            location_id=uuid.UUID(location_id),
            quantity_delta=Decimal("5"),
            movement_type="IN",
            stock_document_id=document.id,
            created_by="system",
            created_at=datetime.now(UTC) - timedelta(days=days_ago),
        )
    )
    session.flush()


def test_dormant_stock_report_flags_old_and_no_movement(
    admin_client: TestClient, reporting_session: Session
) -> None:
    uom = create_uom(admin_client)
    type_code = ensure_product_type(admin_client, code="STANDARD")["code"]
    warehouse = create_warehouse(admin_client, code="WH-DORM")
    location = create_location(admin_client, warehouse_id=warehouse["id"])
    recent = create_product(admin_client, uom_id=uom["id"], sku="DORM-RECENT", type_code=type_code)
    old = create_product(admin_client, uom_id=uom["id"], sku="DORM-OLD", type_code=type_code)
    never = create_product(admin_client, uom_id=uom["id"], sku="DORM-NEVER", type_code=type_code)
    # Recent: a real IN posting today.
    post_in(
        admin_client,
        warehouse_id=warehouse["id"],
        product_id=recent["id"],
        location_id=location["id"],
        quantity=10,
        unit_cost="2.50",
    )
    # Old: balance plus a log row 100 days ago.
    _set_wac(reporting_session, old["id"], "4.0000")
    _add_balance(reporting_session, product_id=old["id"], location_id=location["id"], on_hand="5")
    _old_movement(
        reporting_session,
        product_id=old["id"],
        location_id=location["id"],
        warehouse_id=warehouse["id"],
        days_ago=100,
    )
    # Never moved: balance only.
    _set_wac(reporting_session, never["id"], "1.5000")
    _add_balance(reporting_session, product_id=never["id"], location_id=location["id"], on_hand="8")
    reporting_session.commit()

    body = _get(admin_client, DORMANT_URL)  # default 90 days from settings
    assert body["meta"]["days"] == 90
    codes = {row["product_code"]: row for row in body["data"]}
    assert set(codes) == {"DORM-OLD", "DORM-NEVER"}  # recent movement excluded
    assert codes["DORM-NEVER"]["last_movement_at"] is None
    assert codes["DORM-OLD"]["last_movement_at"] is not None
    assert dec(codes["DORM-OLD"]["value"]) == Decimal("20.00")  # 5 x 4.0000
    assert dec(codes["DORM-NEVER"]["value"]) == Decimal("12.00")  # 8 x 1.5000
    assert body["pagination"]["total"] == 2

    # A wider window reclassifies the 100-day movement as recent.
    wide = _get(admin_client, DORMANT_URL, days=200)
    assert [row["product_code"] for row in wide["data"]] == ["DORM-NEVER"]
    assert wide["meta"]["days"] == 200


# ---------------------------------------------------------------------------
# PO status (real PO/GRN flow)
# ---------------------------------------------------------------------------


def test_purchase_order_status_report_shows_open_quantities_and_received_pct(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = receiving_world(admin_client, reporting_session)
    po = confirmed_po(admin_client, w, quantity="10", unit_cost="10.0000")
    post_receipt_ok(
        admin_client,
        payload_for(
            po,
            [receipt_line(po, quantity="4", location_id=w["location"]["id"])],
        ),
    )
    received = get_po(admin_client, po["id"])
    # A true Planned (10) order: incomplete work-in-progress seeded directly
    # (a complete standard PO is created at Entered 20 instead).
    reporting_session.add(
        PurchaseOrder(
            document_type="PURCHASE_ORDER",
            document_number="PO-PLANNED-1",
            status=10,
            version=1,
            currency_code="GBP",
            supplier_id=uuid.UUID(w["supplier"]["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            order_date=date.today(),
            created_by="test",
            updated_by="test",
        )
    )
    reporting_session.commit()
    cancelled = standard_po(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="7")])
    response = po_command(admin_client, cancelled["id"], "cancel", {"reason": "No longer needed."})
    assert response.status_code == 200, response.text

    body = _get(admin_client, PO_STATUS_URL, supplier_id=w["supplier"]["id"])
    rows = {row["document_number"]: row for row in body["data"]}
    row = rows[received["document_number"]]
    assert row["status"] == 40
    assert dec(row["total"]) == dec(received["grand_total"])
    assert dec(row["open_quantity_total"]) == Decimal("6")  # 10 - 4 received
    assert dec(row["received_pct"]) == Decimal("40.00")
    assert row["line_count"] == 1
    # Planned (10) is in the default population; cancelled (99) is not.
    assert rows["PO-PLANNED-1"]["status"] == 10
    assert cancelled["document_number"] not in rows

    only_cancelled = _get(admin_client, PO_STATUS_URL, status=99, supplier_id=w["supplier"]["id"])
    assert [r["document_number"] for r in only_cancelled["data"]] == [cancelled["document_number"]]


# ---------------------------------------------------------------------------
# SO fulfilment (direct orders, statuses 30/40 vs 50)
# ---------------------------------------------------------------------------


def test_sales_order_fulfilment_backordered_only_for_status_30_40(
    admin_client: TestClient, reporting_session: Session
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-SOF", code="WH-SOF"
    )
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    common: dict[str, Any] = {
        "product_id": product["id"],
        "product_sku": product["sku"],
        "uom_id": uom["id"],
        "warehouse_id": warehouse["id"],
        "location_id": location["id"],
        "quantity": "10",
        "allocated_entered": "3",
        "fulfilled": "2",
        "conversion": "2",
    }
    ack_id, _, _ = insert_sales_order(reporting_session, status=30, **common)
    packing_id, _, _ = insert_sales_order(reporting_session, status=50, **common)
    cancelled_id, _, _ = insert_sales_order(reporting_session, status=99, **common)
    reporting_session.expire_all()

    body = _get(admin_client, SO_URL, warehouse_id=warehouse["id"])
    rows = {row["sales_order_id"]: row for row in body["data"]}
    assert set(rows) == {str(ack_id), str(packing_id)}  # 99 excluded by default
    ack = rows[str(ack_id)]
    assert dec(ack["qty_ordered"]) == Decimal("20")  # 10 entered x conversion 2
    assert dec(ack["qty_allocated"]) == Decimal("6")
    assert dec(ack["qty_fulfilled"]) == Decimal("4")
    assert dec(ack["qty_open"]) == Decimal("16")  # (10 - 2) x 2
    # Backordered: (open 8 entered - allocated 3) x 2 = 10.
    assert dec(ack["backordered_qty"]) == Decimal("10")
    assert ack["line_count"] == 1
    # Status 50 order: quantities shown, backordered excluded by definition.
    assert dec(rows[str(packing_id)]["backordered_qty"]) == Decimal("0")

    only_cancelled = _get(admin_client, SO_URL, status=99, warehouse_id=warehouse["id"])
    assert [r["sales_order_id"] for r in only_cancelled["data"]] == [str(cancelled_id)]
    assert dec(only_cancelled["data"][0]["backordered_qty"]) == Decimal("0")


# ---------------------------------------------------------------------------
# P2P-24 supplier performance (real GRN/invoice/return flows)
# ---------------------------------------------------------------------------


def test_P2P_24_supplier_performance_is_derived_and_read_only(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = invoice_world(admin_client, reporting_session)
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(
                w["product"]["id"],
                quantity="10",
                unit_cost="10.0000",
                expected_date=yesterday,
            )
        ],
    )
    confirmed = po_command(admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text
    po = confirmed.json()
    grn = post_receipt_ok(
        admin_client,
        payload_for(po, [receipt_line(po, quantity="8", location_id=w["location"]["id"])]),
    )
    invoice = post_invoice_ok(
        admin_client,
        invoice_payload(
            get_po(admin_client, po["id"]),
            "PERF-1",
            [inv_line(get_po(admin_client, po["id"]), grn, quantity="8", unit_cost="12.0000")],
        ),
    )
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))

    body = _get(admin_client, SUPPLIER_PERF_URL)
    assert body["meta"]["population_current_only"] is True
    rows = {row["supplier_id"]: row for row in body["data"]}
    row = rows[w["supplier"]["id"]]
    assert dec(row["ordered_quantity"]) == Decimal("10")
    assert dec(row["received_quantity"]) == Decimal("8")
    assert dec(row["fill_rate"]) == Decimal("0.8")  # 8 received / 10 ordered
    # Expected yesterday, received today: late.
    assert dec(row["on_time_rate"]) == Decimal("0")
    assert row["on_time_receipt_lines"] == 0
    assert row["receipt_lines_with_expected_date"] == 1
    # 8 x (12 - 10) invoiced at a higher cost than received.
    assert dec(row["price_variance_total"]) == Decimal("16.00")
    assert row["variance_line_count"] == 1
    assert dec(row["returned_quantity"]) == Decimal("2")
    assert dec(row["return_rate"]) == Decimal("0.25")  # 2 / 8

    # Past window: no activity, but the CURRENT ordered population still
    # applies; zero denominators yield null rates, never 0.
    past = _get(admin_client, SUPPLIER_PERF_URL, from_date="2020-01-01", to_date="2020-01-31")
    past_rows = {r["supplier_id"]: r for r in past["data"]}
    past_row = past_rows[w["supplier"]["id"]]
    assert dec(past_row["ordered_quantity"]) == Decimal("10")
    assert dec(past_row["received_quantity"]) == Decimal("0")
    assert dec(past_row["fill_rate"]) == Decimal("0")
    assert past_row["on_time_rate"] is None
    assert past_row["return_rate"] is None
    assert dec(past_row["price_variance_total"]) == Decimal("0")

    # A supplier with no orders, receipts, invoices or returns is absent.
    idle = create_supplier(admin_client, code="SUP-IDLE", name="Idle Supplier")
    again = _get(admin_client, SUPPLIER_PERF_URL)
    assert idle["id"] not in {r["supplier_id"] for r in again["data"]}
    _no_report_audits(reporting_session)


# ---------------------------------------------------------------------------
# Sales analysis (direct documents)
# ---------------------------------------------------------------------------


def test_sales_analysis_groups_and_subtracts_credit_notes_excluding_opening(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    invoice = _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-SA-1",
        document_date=date(2026, 4, 10),
        lines=[("100.00", "20.00", std.id, "20")],
        charges=[{"net": "50.00", "vat": "10.00", "vat_code_id": std.id, "vat_rate_pct": "20"}],
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="CN-SA-1",
        document_date=date(2026, 4, 20),
        lines=[("40.00", "8.00", std.id, "20")],
        charges=[{"net": "10.00", "vat": "2.00", "vat_code_id": std.id, "vat_rate_pct": "20"}],
        invoice_type="CREDIT_NOTE",
        original_invoice_id=invoice.id,
        applied_amount="60.00",
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-SA-OPEN",
        document_date=date(2026, 4, 12),
        lines=[("999.00", "199.80", std.id, "20")],
        is_opening=True,
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-SA-VOID",
        document_date=date(2026, 4, 12),
        lines=[("777.00", "155.40", std.id, "20")],
        status="VOID",
    )
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-SA-MAY",
        document_date=date(2026, 5, 10),
        lines=[("200.00", "40.00", std.id, "20")],
    )
    reporting_session.commit()

    april = {"from_date": "2026-04-01", "to_date": "2026-04-30"}
    by_customer = _get(admin_client, SALES_ANALYSIS_URL, group_by="customer", **april)
    assert len(by_customer["data"]) == 1
    row = by_customer["data"][0]
    assert row["party_id"] == str(p["customer_id"])
    # Lines 100 - 40 plus charges 50 - 10; VAT line 20 - 8 plus line_vat per charge 10 - 2.
    assert dec(row["net_revenue"]) == Decimal("100.00")
    assert dec(row["vat_amount"]) == Decimal("20.00")
    assert row["document_count"] == 2

    by_product = _get(admin_client, SALES_ANALYSIS_URL, group_by="product", **april)
    assert len(by_product["data"]) == 1
    prow = by_product["data"][0]
    assert prow["product_code"] == p["so_line"].product_sku
    # Charges carry no product: excluded under product grouping.
    assert dec(prow["net_revenue"]) == Decimal("60.00")
    assert dec(prow["vat_amount"]) == Decimal("12.00")
    assert prow["document_count"] == 2
    assert prow["category_name"] is not None


# ---------------------------------------------------------------------------
# Purchase analysis (real invoice + posted debit note)
# ---------------------------------------------------------------------------


def _today_month_range() -> tuple[date, date]:
    today = date.today()
    last_day = calendar.monthrange(today.year, today.month)[1]
    return today.replace(day=1), today.replace(day=last_day)


def test_purchase_analysis_subtracts_posted_debit_notes(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = invoice_world(admin_client, reporting_session)
    _po, grn, invoice = recorded_invoice(admin_client, w, reference="PA-1")
    post_return_ok(admin_client, return_payload(grn, invoice, quantity="2"))
    from_date, to_date = _today_month_range()
    window = {"from_date": from_date.isoformat(), "to_date": to_date.isoformat()}

    by_supplier = _get(admin_client, PURCHASE_ANALYSIS_URL, group_by="supplier", **window)
    rows = {r["party_id"]: r for r in by_supplier["data"]}
    row = rows[w["supplier"]["id"]]
    # Invoice net 50 / VAT 10; debit note (return of 2) net 20 / VAT 4 subtracts once.
    assert dec(row["net_amount"]) == Decimal("30.00")
    assert dec(row["vat_amount"]) == Decimal("6.00")
    assert row["document_count"] == 2

    by_product = _get(admin_client, PURCHASE_ANALYSIS_URL, group_by="product", **window)
    assert len(by_product["data"]) == 1
    assert dec(by_product["data"][0]["net_amount"]) == Decimal("30.00")
    assert dec(by_product["data"][0]["vat_amount"]) == Decimal("6.00")


# ---------------------------------------------------------------------------
# Dashboard: financial ties, receipts week, reorder watch
# ---------------------------------------------------------------------------


def _mirror_account(session: Session, code: str, account_type: str) -> Any:
    existing = AccountService(session).get_by_code(code)
    if existing is not None:
        return existing
    account = AccountService(session).create(
        actor="test", code=code, name=f"Account {code}", account_type=account_type
    )
    session.commit()
    return account


def test_dashboard_financial_sections_tie_to_aged_and_bank_gl(
    admin_client: TestClient, reporting_session: Session
) -> None:
    p = _parents(admin_client, reporting_session)
    std = p["vat_std"]
    assert std is not None
    today = date.today()
    _insert_sales_invoice(
        reporting_session,
        p,
        number="SI-DASH-1",
        document_date=date(2026, 1, 1),
        due_date=today - timedelta(days=45),
        lines=[("120.00", "0.00", None, "0")],
    )
    _insert_purchase_invoice(
        reporting_session,
        p,
        number="PI-DASH-1",
        reference="REF-DASH-1",
        document_date=date(2026, 1, 1),
        due_date=today + timedelta(days=10),
        lines=[("100.00", "20.00", std.id, "20")],
    )
    reporting_session.commit()

    # Cash: seeded Main Bank Account -> GL 1100 (no journals: 0). Add an
    # active mirror bank (500.00) and an inactive one (250.00); inactive
    # linked GL accounts still count.
    FiscalCalendarService(reporting_session).generate_fiscal_year(actor="system")
    reporting_session.commit()
    cash = _mirror_account(reporting_session, "1100T", "ASSET")
    inactive_cash = _mirror_account(reporting_session, "1150T", "ASSET")
    revenue = _mirror_account(reporting_session, "4100T", "REVENUE")
    for gl, name, active in (
        (cash, "Mirror Bank", True),
        (inactive_cash, "Dormant Bank", False),
    ):
        reporting_session.add(
            BankAccount(
                name=name,
                gl_account_id=gl.id,
                currency_code="GBP",
                opening_balance=Decimal("0"),
                is_active=active,
                created_by="system",
                updated_by="system",
            )
        )
    reporting_session.commit()
    JournalPostingService(reporting_session).post(
        "admin",
        [
            {
                "account_id": cash.id,
                "debit": Decimal("500.00"),
                "credit": Decimal("0"),
                "description": None,
            },
            {
                "account_id": revenue.id,
                "debit": Decimal("0"),
                "credit": Decimal("500.00"),
                "description": None,
            },
        ],
        today,
        "Dashboard cash test",
        today=today,
    )
    JournalPostingService(reporting_session).post(
        "admin",
        [
            {
                "account_id": inactive_cash.id,
                "debit": Decimal("250.00"),
                "credit": Decimal("0"),
                "description": None,
            },
            {
                "account_id": revenue.id,
                "debit": Decimal("0"),
                "credit": Decimal("250.00"),
                "description": None,
            },
        ],
        today,
        "Dashboard inactive cash test",
        today=today,
    )
    reporting_session.commit()

    body = _get(admin_client, DASHBOARD_URL)
    sections = body["sections"]
    assert body["meta"]["financial_included"] is True
    assert body["meta"]["operational_included"] is True

    cash_section = sections["cash_at_bank"]
    assert cash_section["note"] == "per GL account balances"
    assert dec(cash_section["total"]) == Decimal("750.00")  # 500 + 250 (+ 0 on 1100)
    by_code = {a["gl_account_code"]: a for a in cash_section["per_account"]}
    assert dec(by_code["1100T"]["balance"]) == Decimal("500.00")
    assert dec(by_code["1150T"]["balance"]) == Decimal("250.00")

    overdue = sections["ar_overdue"]
    assert dec(overdue["days_31_60"]) == Decimal("120.00")  # 45 days overdue
    assert dec(overdue["total_overdue"]) == Decimal("120.00")
    summary = sections["aged_summary"]
    assert dec(summary["days_31_60"]) == Decimal("120.00")
    assert dec(summary["total"]) == Decimal("120.00")

    due = sections["ap_due_30d"]
    assert dec(due["amount"]) == Decimal("120.00")  # Current bucket (due in 10 days)
    assert due["null_due_count"] == 0

    # Ties to the aged report endpoints for today.
    aged = _get(admin_client, AR_URL)
    assert dec(summary["total"]) == dec(aged["grand_total_buckets"]["total"])
    assert dec(cash_section["total"]) == sum(
        (dec(a["balance"]) for a in cash_section["per_account"]), Decimal("0")
    )


def test_dashboard_receipts_by_week_and_reorder_watch(
    admin_client: TestClient, reporting_session: Session
) -> None:
    # A real GRN posted today lands in the current ISO week.
    w = invoice_world(admin_client, reporting_session)
    _po, _grn, _invoice = recorded_invoice(admin_client, w, reference="DASH-GRN-1")

    # Reorder watch: one below-ROP link, one without any ROP (skipped).
    uom = create_uom(admin_client, code="EA2")
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-WATCH", code="WH-WATCH"
    )
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    link_product(admin_client, product_id=w["product"]["id"], warehouse_id=warehouse["id"])
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    set_balance(
        reporting_session, product_id=product["id"], location_id=location["id"], on_hand="2"
    )
    low_link = reporting_session.get(ProductWarehouse, uuid.UUID(link["id"]))
    assert low_link is not None
    low_link.reorder_point = Decimal("20")
    reporting_session.commit()
    reporting_session.expire_all()

    body = _get(admin_client, DASHBOARD_URL)
    sections = body["sections"]

    weeks = sections["receipts_by_week"]
    assert len(weeks) == 6
    monday = date.today() - timedelta(days=date.today().weekday())
    assert weeks[-1]["week_start"] == monday.isoformat()
    assert dec(weeks[-1]["quantity"]) == Decimal("5")  # recorded_invoice receives 5
    assert all(dec(week["quantity"]) == Decimal("0") for week in weeks[:-1])

    watch = sections["reorder_watch"]
    watch_codes = [row["product_code"] for row in watch]
    assert "SKU-WATCH" in watch_codes
    watch_row = next(r for r in watch if r["product_code"] == "SKU-WATCH")
    assert dec(watch_row["inventory_position"]) == Decimal("2")
    assert dec(watch_row["effective_rop"]) == Decimal("20")
    assert dec(watch_row["gap"]) == Decimal("18")
    # The null-ROP link (the invoice-world product at WH-WATCH) is skipped.
    assert w["product"]["sku"] not in watch_codes


# ---------------------------------------------------------------------------
# Dashboard permission filtering + operational scope
# ---------------------------------------------------------------------------


def test_dashboard_sections_are_permission_filtered(
    reporting_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    create_role(
        reporting_session,
        code="FINONLY",
        permission_codes=["identity:self", "reports:view", "reports:financial:view"],
    )
    create_role(
        reporting_session,
        code="VIEWONLY",
        permission_codes=["identity:self", "reports:view"],
    )
    create_role(
        reporting_session,
        code="NOTHING",
        permission_codes=["identity:self"],
    )
    create_user(
        reporting_session,
        login="ops-dash",
        password=PO_PASSWORD,
        role_codes=["OPERATIONS"],
    )
    create_user(
        reporting_session,
        login="fin-dash",
        password=PO_PASSWORD,
        role_codes=["FINONLY"],
    )
    create_user(
        reporting_session,
        login="view-dash",
        password=PO_PASSWORD,
        role_codes=["VIEWONLY"],
    )
    create_user(
        reporting_session,
        login="none-dash",
        password=PO_PASSWORD,
        role_codes=["NOTHING"],
    )

    # Operational-only: operational panels, no financial fields.
    sign_in(reporting_client, platform_engine, "ops-dash", PO_PASSWORD)
    body = _get(reporting_client, DASHBOARD_URL)
    sections = body["sections"]
    assert body["meta"]["financial_included"] is False
    assert body["meta"]["operational_included"] is True
    assert "stock_valuation" in sections
    for key in ("cash_at_bank", "ar_overdue", "ap_due_30d", "aged_summary"):
        assert key not in sections, key
    # Operational endpoint itself is allowed for this user.
    assert _get_status(reporting_client, VALUATION_URL).status_code == 200

    # Financial-only: financial tiles, no stock panels.
    sign_in(reporting_client, platform_engine, "fin-dash", PO_PASSWORD)
    body = _get(reporting_client, DASHBOARD_URL)
    sections = body["sections"]
    assert body["meta"]["financial_included"] is True
    assert body["meta"]["operational_included"] is False
    assert "cash_at_bank" in sections
    for key in (
        "stock_valuation",
        "stock_by_category",
        "receipts_by_week",
        "reorder_watch",
        "open_orders",
    ):
        assert key not in sections, key
    # ...and operational endpoints are denied.
    assert _get_status(reporting_client, VALUATION_URL).status_code == 403

    # reports:view alone: 200 with empty sections (page renders empty state).
    sign_in(reporting_client, platform_engine, "view-dash", PO_PASSWORD)
    body = _get(reporting_client, DASHBOARD_URL)
    assert body["sections"] == {}
    assert body["meta"]["financial_included"] is False
    assert body["meta"]["operational_included"] is False

    # Without reports:view the dashboard itself is denied.
    sign_in(reporting_client, platform_engine, "none-dash", PO_PASSWORD)
    assert _get_status(reporting_client, DASHBOARD_URL).status_code == 403
    _no_report_audits(reporting_session)


def test_open_orders_counts_on_dashboard(
    admin_client: TestClient, reporting_session: Session
) -> None:
    w = receiving_world(admin_client, reporting_session)
    confirmed_po(admin_client, w, quantity="5")  # PO status 30 (open)
    # Planned (10) does not count as open (20/30 only): seeded directly.
    reporting_session.add(
        PurchaseOrder(
            document_type="PURCHASE_ORDER",
            document_number="PO-PLANNED-OPEN",
            status=10,
            version=1,
            currency_code="GBP",
            supplier_id=uuid.UUID(w["supplier"]["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            order_date=date.today(),
            created_by="test",
            updated_by="test",
        )
    )
    reporting_session.commit()
    uom = create_uom(admin_client, code="EA3")
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-OPEN", code="WH-OPEN"
    )
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    insert_sales_order(
        reporting_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="5",
        status=40,
    )
    insert_sales_order(
        reporting_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="5",
        status=50,
    )
    reporting_session.expire_all()

    body = _get(admin_client, DASHBOARD_URL)
    open_orders = body["sections"]["open_orders"]
    assert open_orders["purchase_orders_open"] == 1  # only the confirmed 30
    assert open_orders["sales_orders_open"] == 1  # only the 40, not the 50
