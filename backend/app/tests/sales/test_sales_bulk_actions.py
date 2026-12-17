"""Bulk sales-chain action tests (feature 30, X-36).

Covers per-row savepoint isolation, partial success, shared dialog inputs,
remaining-quantity invoicing across shipments (including non-stock lines and
charges), performance of the owning named commands, payload validation,
permissions, missing idempotency keys and replay without duplicate side
effects.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.finance.ledger.models import AccountingPeriod
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.inventory.stock.models import InventoryBalance, StockDocument, StockLog
from app.domains.platform.models import AuditEvent, OutboxMessage
from app.domains.sales.fulfilment.models import SalesOrderAllocation, Shipment, ShipmentLine
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import SalesOrder
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import create_uom, idempotency_headers
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    allocate_ok,
    create_shipment_ok,
    dispatch_ok,
    pick_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import sales_world
from app.tests.sales.test_sales_orders import (
    PASSWORD,
    line_payload,
    make_charge_definition,
    make_customer,
    make_product,
    standard_so,
)

ACK = "/api/v1/sales-orders/bulk/acknowledge"
ALLOC = "/api/v1/sales-orders/bulk/allocate"
SHIP = "/api/v1/sales-orders/bulk/create-shipments"
DISPATCH = "/api/v1/shipments/bulk/dispatch"
INVOICE = "/api/v1/shipments/bulk/create-invoices"


def _assert_bulk_shape(body: dict[str, Any]) -> None:
    results = body["results"]
    assert isinstance(results, list) and results
    assert body["succeeded"] == sum(1 for row in results if row["outcome"] == "SUCCEEDED")
    assert body["failed"] == sum(1 for row in results if row["outcome"] == "FAILED")
    assert body["skipped"] == sum(1 for row in results if row["outcome"] == "SKIPPED")
    for row in results:
        assert set(row) == {
            "id",
            "document_number",
            "outcome",
            "message",
            "created_document_numbers",
        }


def test_X_36_bulk_acknowledge_partial_success_isolates_rows(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    good = standard_so(admin_client, w)
    blocked_customer = make_customer(
        admin_client,
        code="CUS-NOCREDIT",
        name="No Credit Ltd",
        vat_code_id=w["vat"]["id"],
        payment_term_id=w["term"]["id"],
        credit_limit="0.0000",
        address_line1="1 Low Lane",
        city="Townsworth",
        postcode="AB1 2CD",
        country_code="GB",
    )
    blocked = standard_so(admin_client, w, customer_id=blocked_customer["id"])

    response = admin_client.post(
        ACK,
        json={"sales_order_ids": [good["id"], blocked["id"]]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert [row["id"] for row in body["results"]] == [good["id"], blocked["id"]]
    assert body["succeeded"] == 1
    assert body["failed"] == 1
    assert body["skipped"] == 0
    good_row, blocked_row = body["results"]
    assert good_row["document_number"] == good["document_number"]
    assert good_row["outcome"] == "SUCCEEDED"
    assert good_row["message"] is None
    assert good_row["created_document_numbers"] == []
    assert blocked_row["document_number"] == blocked["document_number"]
    assert blocked_row["outcome"] == "FAILED"
    assert blocked_row["message"] is not None
    assert "credit limit" in blocked_row["message"]
    assert blocked_row["created_document_numbers"] == []

    so_session.expire_all()
    good_order = so_session.get(SalesOrder, uuid.UUID(good["id"]))
    blocked_order = so_session.get(SalesOrder, uuid.UUID(blocked["id"]))
    assert good_order is not None and good_order.status == 30
    assert blocked_order is not None and blocked_order.status == 20
    audit_rows = (
        so_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "sales_order.acknowledged",
                AuditEvent.entity_id.in_([good["id"], blocked["id"]]),
            )
        )
        .scalars()
        .all()
    )
    assert [row.entity_id for row in audit_rows] == [good["id"]]


def test_X_36_bulk_allocate_partial_success_shortfall_and_unknown_id(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    short = standard_so(admin_client, w)
    acknowledge_ok(admin_client, short["id"])  # no stock yet: shortfall
    stock_in(admin_client, w, quantity="2")
    unacknowledged = standard_so(admin_client, w)
    unknown_id = str(uuid.uuid4())

    response = admin_client.post(
        ALLOC,
        json={"sales_order_ids": [short["id"], unacknowledged["id"], unknown_id]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert [row["id"] for row in body["results"]] == [
        short["id"],
        unacknowledged["id"],
        unknown_id,
    ]
    assert body["succeeded"] == 1
    assert body["failed"] == 2
    assert body["skipped"] == 0
    short_row, wrong_status_row, unknown_row = body["results"]
    assert short_row["document_number"] == short["document_number"]
    assert short_row["outcome"] == "SUCCEEDED"
    assert short_row["message"] is not None
    assert "shortfall" in short_row["message"]
    assert wrong_status_row["document_number"] == unacknowledged["document_number"]
    assert wrong_status_row["outcome"] == "FAILED"
    assert wrong_status_row["message"] is not None
    assert "cannot be allocated" in wrong_status_row["message"]
    assert unknown_row["document_number"] is None
    assert unknown_row["outcome"] == "FAILED"
    assert unknown_row["message"] == "Sales order not found."

    so_session.expire_all()
    short_order = so_session.get(SalesOrder, uuid.UUID(short["id"]))
    wrong_order = so_session.get(SalesOrder, uuid.UUID(unacknowledged["id"]))
    assert short_order is not None and short_order.status == 40
    assert wrong_order is not None and wrong_order.status == 20
    allocations = (
        so_session.execute(
            select(SalesOrderAllocation).where(
                SalesOrderAllocation.sales_order_id == uuid.UUID(short["id"])
            )
        )
        .scalars()
        .all()
    )
    assert allocations
    assert all(row.state == "ACTIVE" for row in allocations)


def test_X_36_bulk_create_shipments_partial_success_and_created_numbers(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    ready = standard_so(admin_client, w)
    acknowledge_ok(admin_client, ready["id"])
    not_ready = standard_so(admin_client, w)

    response = admin_client.post(
        SHIP,
        json={"sales_order_ids": [ready["id"], not_ready["id"]]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert [row["id"] for row in body["results"]] == [ready["id"], not_ready["id"]]
    assert body["succeeded"] == 1
    assert body["failed"] == 1
    ready_row, failed_row = body["results"]
    assert ready_row["document_number"] == ready["document_number"]
    assert ready_row["outcome"] == "SUCCEEDED"
    assert len(ready_row["created_document_numbers"]) == 1
    assert failed_row["document_number"] == not_ready["document_number"]
    assert failed_row["outcome"] == "FAILED"
    assert failed_row["message"] is not None
    assert "cannot be shipped" in failed_row["message"]
    assert failed_row["created_document_numbers"] == []

    so_session.expire_all()
    shipments = (
        so_session.execute(
            select(Shipment).where(Shipment.sales_order_id == uuid.UUID(ready["id"]))
        )
        .scalars()
        .all()
    )
    assert [row.document_number for row in shipments] == ready_row["created_document_numbers"]
    other_shipments = so_session.execute(
        select(func.count())
        .select_from(Shipment)
        .where(Shipment.sales_order_id == uuid.UUID(not_ready["id"]))
    ).scalar_one()
    assert other_shipments == 0


def test_X_36_bulk_dispatch_shared_values_and_partial_failure(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")

    def packed_shipment() -> dict[str, Any]:
        order = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="1")])
        acknowledge_ok(admin_client, order["id"])
        return create_shipment_ok(admin_client, order["id"])[0]

    first = packed_shipment()
    already = packed_shipment()
    dispatch_ok(admin_client, already["id"], {"carrier": "OLD"})
    second = packed_shipment()
    dispatch_date = date.today()

    response = admin_client.post(
        DISPATCH,
        json={
            "shipment_ids": [first["id"], already["id"], second["id"]],
            "dispatch_date": dispatch_date.isoformat(),
            "carrier": "  UPS  ",
            "tracking_number": "  TRK-123  ",
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert [row["id"] for row in body["results"]] == [
        first["id"],
        already["id"],
        second["id"],
    ]
    assert body["succeeded"] == 2
    assert body["failed"] == 1
    assert body["skipped"] == 0
    first_row, already_row, second_row = body["results"]
    assert first_row["document_number"] == first["document_number"]
    assert first_row["outcome"] == "SUCCEEDED"
    assert first_row["created_document_numbers"] == []
    assert already_row["document_number"] == already["document_number"]
    assert already_row["outcome"] == "FAILED"
    assert already_row["message"] is not None
    assert "already been dispatched" in already_row["message"]
    assert second_row["document_number"] == second["document_number"]
    assert second_row["outcome"] == "SUCCEEDED"

    so_session.expire_all()
    for shipment in (first, second):
        row = so_session.get(Shipment, uuid.UUID(shipment["id"]))
        assert row is not None
        assert row.status == "DISPATCHED"
        assert row.carrier == "UPS"
        assert row.tracking_number == "TRK-123"
        assert row.dispatch_date == dispatch_date
    audit_count = so_session.execute(
        select(func.count())
        .select_from(AuditEvent)
        .where(AuditEvent.action == "shipment.dispatched")
    ).scalar_one()
    assert audit_count == 3  # the original dispatch + two bulk successes


def _build_two_shipment_order(
    admin_client: TestClient, w: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    order_charge = make_charge_definition(
        admin_client,
        code="ORD-BULK",
        basis="FLAT",
        applies_per="ORDER",
        rate="7.0000",
        vat_code_id=w["vat"]["id"],
    )
    shipment_charge = make_charge_definition(
        admin_client,
        code="SHP-BULK",
        basis="FLAT",
        applies_per="SHIPMENT",
        rate="5.0000",
        vat_code_id=w["vat"]["id"],
    )
    stock_in(admin_client, w, quantity="10")
    order = standard_so(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["service_product"]["id"], quantity="2"),
        ],
        charges=[
            {"charge_definition_id": order_charge["id"]},
            {"charge_definition_id": shipment_charge["id"]},
        ],
    )
    acknowledge_ok(admin_client, order["id"])
    shipment1 = create_shipment_ok(admin_client, order["id"])[0]
    pick_ok(
        admin_client,
        shipment1["id"],
        [
            {
                "shipment_line_id": shipment1["lines"][0]["id"],
                "quantity_picked": "2",
                "short_pick_reason": "Partial shipment for bulk invoice test.",
            }
        ],
    )
    dispatched1 = dispatch_ok(admin_client, shipment1["id"], {"carrier": "DPD"})
    allocate_ok(admin_client, order["id"])
    shipment2 = create_shipment_ok(admin_client, order["id"])[0]
    dispatched2 = dispatch_ok(admin_client, shipment2["id"], {"carrier": "DHL"})
    return order, dispatched1, dispatched2, shipment2


def test_X_36_bulk_create_invoices_one_per_shipment_and_skipped_rerun(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, dispatched1, dispatched2, _shipment2 = _build_two_shipment_order(admin_client, w)

    stock_in(admin_client, w, quantity="1")
    packed_order = standard_so(
        admin_client, w, lines=[line_payload(w["product"]["id"], quantity="1")]
    )
    acknowledge_ok(admin_client, packed_order["id"])
    packed = create_shipment_ok(admin_client, packed_order["id"])[0]
    unknown_id = str(uuid.uuid4())

    document_date = date.today()
    response = admin_client.post(
        INVOICE,
        json={
            "shipment_ids": [dispatched1["id"], packed["id"], dispatched2["id"], unknown_id],
            "document_date": document_date.isoformat(),
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert [row["id"] for row in body["results"]] == [
        dispatched1["id"],
        packed["id"],
        dispatched2["id"],
        unknown_id,
    ]
    assert body["succeeded"] == 2
    assert body["failed"] == 2
    assert body["skipped"] == 0
    inv1_row, packed_row, inv2_row, unknown_row = body["results"]
    assert inv1_row["document_number"] == dispatched1["document_number"]
    assert inv1_row["outcome"] == "SUCCEEDED"
    assert len(inv1_row["created_document_numbers"]) == 1
    assert packed_row["document_number"] == packed["document_number"]
    assert packed_row["outcome"] == "FAILED"
    assert packed_row["message"] is not None
    assert "dispatched" in packed_row["message"]
    assert inv2_row["document_number"] == dispatched2["document_number"]
    assert inv2_row["outcome"] == "SUCCEEDED"
    assert len(inv2_row["created_document_numbers"]) == 1
    assert unknown_row["document_number"] is None
    assert unknown_row["outcome"] == "FAILED"
    assert unknown_row["message"] == "Shipment not found."

    created_numbers = (
        inv1_row["created_document_numbers"][0],
        inv2_row["created_document_numbers"][0],
    )
    assert created_numbers[0] != created_numbers[1]
    so_session.expire_all()
    invoices = (
        so_session.execute(
            select(SalesInvoice)
            .where(
                SalesInvoice.sales_order_id == uuid.UUID(order["id"]),
                SalesInvoice.invoice_type == "INVOICE",
            )
            .order_by(SalesInvoice.document_number)
        )
        .scalars()
        .all()
    )
    assert sorted(row.document_number for row in invoices) == sorted(created_numbers)
    by_number = {row.document_number: row for row in invoices}
    invoice1 = by_number[created_numbers[0]]
    invoice2 = by_number[created_numbers[1]]
    assert invoice1.document_date == document_date
    assert invoice2.document_date == document_date

    inv1_lines = {line.shipment_line_id: line for line in invoice1.lines}
    assert len(invoice1.lines) == 2
    assert inv1_lines[uuid.UUID(dispatched1["lines"][0]["id"])].quantity == Decimal("2")
    assert inv1_lines[uuid.UUID(dispatched1["lines"][0]["id"])].quantity_stock_uom == Decimal("2")
    non_stock_line = next(line for line in invoice1.lines if line.shipment_line_id is None)
    assert non_stock_line.sales_order_line_id == uuid.UUID(order["lines"][1]["id"])
    assert non_stock_line.quantity == Decimal("2")
    assert {charge.definition_code for charge in invoice1.charges} == {
        "ORD-BULK",
        "SHP-BULK",
    }

    assert len(invoice2.lines) == 1
    inv2_line = invoice2.lines[0]
    assert inv2_line.shipment_line_id == uuid.UUID(dispatched2["lines"][0]["id"])
    assert inv2_line.quantity == Decimal("3")
    assert inv2_line.quantity_stock_uom == Decimal("3")
    assert {charge.definition_code for charge in invoice2.charges} == {"SHP-BULK"}

    so_order = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert so_order is not None
    so_lines = sorted(so_order.lines, key=lambda row: row.line_number)
    assert so_lines[0].quantity_invoiced == Decimal("5")
    assert so_lines[0].quantity_invoiced_stock_uom == Decimal("5")
    assert so_lines[1].quantity_invoiced == Decimal("2")

    rerun = admin_client.post(
        INVOICE,
        json={"shipment_ids": [dispatched1["id"], dispatched2["id"]]},
        headers=idempotency_headers(),
    )
    assert rerun.status_code == 200, rerun.text
    rerun_body = rerun.json()
    _assert_bulk_shape(rerun_body)
    assert rerun_body["succeeded"] == 0
    assert rerun_body["failed"] == 0
    assert rerun_body["skipped"] == 2
    assert all(row["outcome"] == "SKIPPED" for row in rerun_body["results"])
    assert all(row["message"] == "Nothing left to invoice." for row in rerun_body["results"])
    assert all(row["created_document_numbers"] == [] for row in rerun_body["results"])
    so_session.expire_all()
    invoice_count = so_session.execute(
        select(func.count())
        .select_from(SalesInvoice)
        .where(
            SalesInvoice.sales_order_id == uuid.UUID(order["id"]),
            SalesInvoice.invoice_type == "INVOICE",
        )
    ).scalar_one()
    assert invoice_count == 2


def test_X_36_bulk_create_invoice_converts_sales_uom_and_never_over_invoices(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    case_uom = create_uom(admin_client, code="CASE", precision=0)
    product = make_product(
        admin_client,
        sku="BULK-CASE",
        vat_code_id=w["vat"]["id"],
        sales_uom_id=case_uom["id"],
        sales_uom_conversion="12.0000",
        retail_price="120.0000",
    )
    stock_in(admin_client, w, quantity="24", product_id=product["id"], unit_cost="1.0000")
    order = standard_so(admin_client, w, lines=[line_payload(product["id"], quantity="2")])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    response = admin_client.post(
        INVOICE,
        json={"shipment_ids": [dispatched["id"]]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    _assert_bulk_shape(body)
    assert body["succeeded"] == 1
    invoice_number = body["results"][0]["created_document_numbers"][0]
    so_session.expire_all()
    invoice = so_session.execute(
        select(SalesInvoice).where(SalesInvoice.document_number == invoice_number)
    ).scalar_one()
    assert len(invoice.lines) == 1
    assert invoice.lines[0].quantity == Decimal("2")
    assert invoice.lines[0].quantity_stock_uom == Decimal("24")

    # A remainder smaller than one sales-UoM unit floors to zero and SKIPS
    # rather than over-invoicing a fractional CASE.
    short_product = make_product(
        admin_client,
        sku="BULK-CASE-SHORT",
        vat_code_id=w["vat"]["id"],
        sales_uom_id=case_uom["id"],
        sales_uom_conversion="12.0000",
        retail_price="120.0000",
    )
    stock_in(admin_client, w, quantity="10", product_id=short_product["id"], unit_cost="1.0000")
    short_order = standard_so(
        admin_client, w, lines=[line_payload(short_product["id"], quantity="1")]
    )
    acknowledge_ok(admin_client, short_order["id"])
    short_shipment = create_shipment_ok(admin_client, short_order["id"])[0]
    short_dispatched = dispatch_ok(admin_client, short_shipment["id"], {"carrier": "DPD"})
    skipped = admin_client.post(
        INVOICE,
        json={"shipment_ids": [short_dispatched["id"]]},
        headers=idempotency_headers(),
    )
    assert skipped.status_code == 200, skipped.text
    skipped_body = skipped.json()
    _assert_bulk_shape(skipped_body)
    assert skipped_body["skipped"] == 1
    assert skipped_body["results"][0]["outcome"] == "SKIPPED"
    assert skipped_body["results"][0]["message"] == "Nothing left to invoice."


def test_X_36_failed_row_savepoint_rolls_back_partial_writes(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5", unit_cost="2.0000")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]

    period = (
        so_session.execute(select(AccountingPeriod).order_by(AccountingPeriod.start_date.asc()))
        .scalars()
        .first()
    )
    assert period is not None
    FiscalCalendarService(so_session).close_period(
        actor="admin",
        period_id=period.id,
        today=period.ap_cutoff_date + timedelta(days=1),
    )
    so_session.commit()
    so_session.expire_all()

    product_id = uuid.UUID(w["product"]["id"])
    location_id = uuid.UUID(w["loc_a"]["id"])
    shipment_id = uuid.UUID(shipment["id"])
    balance = so_session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == product_id,
            InventoryBalance.location_id == location_id,
        )
    ).scalar_one()
    on_hand_before = balance.on_hand
    stock_doc_count_before = so_session.execute(
        select(func.count()).select_from(StockDocument)
    ).scalar_one()
    stock_log_count_before = so_session.execute(
        select(func.count()).select_from(StockLog)
    ).scalar_one()
    order_before = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert order_before is not None
    order_status_before = order_before.status

    failed = admin_client.post(
        DISPATCH,
        json={
            "shipment_ids": [shipment["id"]],
            "dispatch_date": period.start_date.isoformat(),
        },
        headers=idempotency_headers(),
    )
    assert failed.status_code == 200, failed.text
    failed_body = failed.json()
    _assert_bulk_shape(failed_body)
    assert failed_body["failed"] == 1
    failed_row = failed_body["results"][0]
    assert failed_row["document_number"] == shipment["document_number"]
    assert failed_row["outcome"] == "FAILED"
    assert failed_row["message"] is not None

    so_session.expire_all()
    shipment_after = so_session.get(Shipment, shipment_id)
    assert shipment_after is not None
    assert shipment_after.status == "PACKED"
    assert shipment_after.dispatch_date is None
    assert shipment_after.stock_document_id is None
    shipment_lines = (
        so_session.execute(select(ShipmentLine).where(ShipmentLine.shipment_id == shipment_id))
        .scalars()
        .all()
    )
    assert shipment_lines
    assert all(line.quantity_shipped is None for line in shipment_lines)
    allocations = (
        so_session.execute(
            select(SalesOrderAllocation).where(
                SalesOrderAllocation.sales_order_id == uuid.UUID(order["id"])
            )
        )
        .scalars()
        .all()
    )
    assert allocations
    assert all(row.state == "ACTIVE" for row in allocations)
    order_after = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert order_after is not None
    assert order_after.status == order_status_before
    balance_after = so_session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == product_id,
            InventoryBalance.location_id == location_id,
        )
    ).scalar_one()
    assert balance_after.on_hand == on_hand_before
    assert (
        so_session.execute(select(func.count()).select_from(StockDocument)).scalar_one()
        == stock_doc_count_before
    )
    assert (
        so_session.execute(select(func.count()).select_from(StockLog)).scalar_one()
        == stock_log_count_before
    )
    assert (
        so_session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.action == "shipment.dispatched",
                AuditEvent.entity_id == shipment["id"],
            )
        ).scalar_one()
        == 0
    )
    assert (
        so_session.execute(
            select(func.count())
            .select_from(OutboxMessage)
            .where(
                OutboxMessage.event_type == "ShipmentDispatched",
                OutboxMessage.aggregate_id == shipment["id"],
            )
        ).scalar_one()
        == 0
    )

    # The same shipment dispatches cleanly afterwards: the failed savepoint
    # left no stale rows or corrupted ORM state behind.
    retry = admin_client.post(
        DISPATCH,
        json={"shipment_ids": [shipment["id"]], "dispatch_date": date.today().isoformat()},
        headers=idempotency_headers(),
    )
    assert retry.status_code == 200, retry.text
    retry_body = retry.json()
    _assert_bulk_shape(retry_body)
    assert retry_body["succeeded"] == 1
    so_session.expire_all()
    shipped = so_session.get(Shipment, shipment_id)
    assert shipped is not None
    assert shipped.status == "DISPATCHED"
    assert shipped.dispatch_date == date.today()


def test_X_36_bulk_idempotency_replay_returns_same_response(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    key = str(uuid.uuid4())
    payload = {"sales_order_ids": [order["id"]]}
    first = admin_client.post(ACK, json=payload, headers={"Idempotency-Key": key})
    assert first.status_code == 200, first.text
    assert first.json()["succeeded"] == 1
    replay = admin_client.post(ACK, json=payload, headers={"Idempotency-Key": key})
    assert replay.status_code == 200, replay.text
    assert replay.json() == first.json()
    so_session.expire_all()
    acknowledged = so_session.execute(
        select(func.count())
        .select_from(AuditEvent)
        .where(
            AuditEvent.action == "sales_order.acknowledged",
            AuditEvent.entity_id == order["id"],
        )
    ).scalar_one()
    assert acknowledged == 1
    outbox_events = so_session.execute(
        select(func.count())
        .select_from(OutboxMessage)
        .where(
            OutboxMessage.event_type == "SalesOrderAcknowledged",
            OutboxMessage.aggregate_id == order["id"],
        )
    ).scalar_one()
    assert outbox_events == 1


def test_X_36_bulk_payload_validation_and_missing_idempotency_key(
    admin_client: TestClient,
) -> None:
    endpoints = (
        (ACK, "sales_order_ids"),
        (ALLOC, "sales_order_ids"),
        (SHIP, "sales_order_ids"),
        (DISPATCH, "shipment_ids"),
        (INVOICE, "shipment_ids"),
    )
    for path, field in endpoints:
        empty = admin_client.post(path, json={field: []}, headers=idempotency_headers())
        assert empty.status_code == 422, (path, empty.text)
        too_many = admin_client.post(
            path,
            json={field: [str(uuid.uuid4()) for _ in range(101)]},
            headers=idempotency_headers(),
        )
        assert too_many.status_code == 422, (path, too_many.text)
        duplicate_id = str(uuid.uuid4())
        duplicate = admin_client.post(
            path,
            json={field: [duplicate_id, duplicate_id]},
            headers=idempotency_headers(),
        )
        assert duplicate.status_code == 422, (path, duplicate.text)
        invalid = admin_client.post(
            path,
            json={field: ["not-a-uuid"]},
            headers=idempotency_headers(),
        )
        assert invalid.status_code == 422, (path, invalid.text)
        missing_key = admin_client.post(path, json={field: [str(uuid.uuid4())]})
        assert missing_key.status_code == 422, (path, missing_key.text)

    assert (
        admin_client.post(
            DISPATCH,
            json={"shipment_ids": [str(uuid.uuid4())], "carrier": "x" * 101},
            headers=idempotency_headers(),
        ).status_code
        == 422
    )
    assert (
        admin_client.post(
            DISPATCH,
            json={"shipment_ids": [str(uuid.uuid4())], "tracking_number": "x" * 101},
            headers=idempotency_headers(),
        ).status_code
        == 422
    )
    assert (
        admin_client.post(
            DISPATCH,
            json={"shipment_ids": [str(uuid.uuid4())], "dispatch_date": "not-a-date"},
            headers=idempotency_headers(),
        ).status_code
        == 422
    )
    assert (
        admin_client.post(
            INVOICE,
            json={"shipment_ids": [str(uuid.uuid4())], "document_date": "not-a-date"},
            headers=idempotency_headers(),
        ).status_code
        == 422
    )


def test_X_36_bulk_actions_require_permission(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    create_user(
        so_session,
        login="bulk-noperm",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "sales:order:view",
            "sales:allocation:view",
            "sales:shipment:view",
            "sales:invoice:view",
        ],
    )
    sign_in(admin_client, platform_engine, "bulk-noperm", PASSWORD)
    for path, field in (
        (ACK, "sales_order_ids"),
        (ALLOC, "sales_order_ids"),
        (SHIP, "sales_order_ids"),
        (DISPATCH, "shipment_ids"),
        (INVOICE, "shipment_ids"),
    ):
        response = admin_client.post(
            path,
            json={field: [str(uuid.uuid4())]},
            headers=idempotency_headers(),
        )
        assert response.status_code == 403, (path, response.text)
