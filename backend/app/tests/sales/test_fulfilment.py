"""Allocation, picking, packing and shipping tests (feature 16).

Covers O2C-18..23, O2C-25..28, O2C-32, P2I-19, P2I-20, R2R-15, X-27, X-28
and GLD-08 (spec step 8 names verbatim), the step-9 concurrency race, and
extras: expired/QC lots never allocate, default-location-first, sales-UoM
conversion, packed-not-invoiceable, permissions and multi-warehouse
shipments.
"""

from __future__ import annotations

import threading
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.finance.ledger.models import Account, JournalEntry
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.inventory.lots.models import InventoryLot
from app.domains.inventory.stock.models import InventoryBalance, StockLog
from app.domains.sales.fulfilment.services import AllocationService, derived_allocation_state
from app.domains.sales.orders.models import SalesOrderLine
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_location,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)
from app.tests.purchasing.test_purchase_orders import command as po_command
from app.tests.sales.test_sales_orders import (
    PASSWORD,
    command,
    create_so,
    dec,
    get_so,
    line_payload,
    make_charge_definition,
    make_product,
    make_vat,
    patch_ok,
    standard_so,
    world,
)


def fulfil_world(client: TestClient, session: Session) -> dict[str, Any]:
    """Sales world plus locations, a product-warehouse link and a fiscal year."""

    FiscalCalendarService(session).generate_fiscal_year(actor="system")
    session.commit()
    w = world(client)
    w["loc_a"] = create_location(
        client,
        warehouse_id=w["warehouse"]["id"],
        code="A-01",
        zone="A",
        rack="1",
        shelf="1",
    )
    w["loc_b"] = create_location(
        client,
        warehouse_id=w["warehouse"]["id"],
        code="B-01",
        zone="B",
        rack="1",
        shelf="1",
    )
    link = client.post(
        "/api/v1/product-warehouses",
        json={"product_id": w["product"]["id"], "warehouse_id": w["warehouse"]["id"]},
        headers=idempotency_headers(),
    )
    assert link.status_code == 201, link.text
    w["link"] = link.json()
    return w


def post_stock_in(
    client: TestClient,
    *,
    warehouse_id: str,
    lines: list[dict[str, Any]],
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/stock/movements",
        json={"movement_type": "IN", "warehouse_id": warehouse_id, "lines": lines},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def stock_in(
    client: TestClient,
    w: dict[str, Any],
    *,
    quantity: str = "10",
    unit_cost: str = "2.0000",
    location_key: str = "loc_a",
    product_id: str | None = None,
    warehouse_id: str | None = None,
    **line_fields: Any,
) -> dict[str, Any]:
    line: dict[str, Any] = {
        "product_id": product_id or w["product"]["id"],
        "location_id": w[location_key]["id"],
        "quantity": quantity,
        "unit_cost": unit_cost,
    }
    line.update(line_fields)
    return post_stock_in(client, warehouse_id=warehouse_id or w["warehouse"]["id"], lines=[line])


def balance_row(session: Session, *, product_id: str, location_id: str) -> InventoryBalance | None:
    session.expire_all()
    return session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == uuid.UUID(product_id),
            InventoryBalance.location_id == uuid.UUID(location_id),
        )
    ).scalar_one_or_none()


def acknowledge_ok(client: TestClient, so_id: str) -> dict[str, Any]:
    response = command(client, so_id, "acknowledge")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def get_allocations(client: TestClient, so_id: str) -> list[dict[str, Any]]:
    response = client.get(f"/api/v1/sales-orders/{so_id}/allocations")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["data"]
    return rows


def active_allocations(client: TestClient, so_id: str) -> list[dict[str, Any]]:
    return [row for row in get_allocations(client, so_id) if row["state"] == "ACTIVE"]


def allocate_ok(client: TestClient, so_id: str) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/sales-orders/{so_id}/allocate", json={}, headers=idempotency_headers()
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def create_shipment_ok(
    client: TestClient, so_id: str, *, warehouse_id: str | None = None
) -> list[dict[str, Any]]:
    payload: dict[str, Any] = {"sales_order_id": so_id}
    if warehouse_id is not None:
        payload["warehouse_id"] = warehouse_id
    response = client.post("/api/v1/shipments", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["data"]
    return rows


def get_shipment(client: TestClient, shipment_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/shipments/{shipment_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def pick_ok(client: TestClient, shipment_id: str, lines: list[dict[str, Any]]) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/shipments/{shipment_id}/pick",
        json={"lines": lines},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def dispatch_ok(
    client: TestClient, shipment_id: str, payload: dict[str, Any] | None = None
) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/shipments/{shipment_id}/dispatch",
        json=payload or {},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def journals_for_shipment(session: Session, shipment_id: str) -> list[JournalEntry]:
    session.expire_all()
    return list(
        session.execute(
            select(JournalEntry).where(
                JournalEntry.source_type == "SHIPMENT",
                JournalEntry.source_id == shipment_id,
            )
        )
        .scalars()
        .all()
    )


def journal_account_totals(
    session: Session, journal: JournalEntry
) -> dict[str, tuple[Decimal, Decimal]]:
    session.expire_all()
    entry = session.get(JournalEntry, journal.id)
    assert entry is not None
    totals: dict[str, tuple[Decimal, Decimal]] = {}
    for line in entry.lines:
        account = session.get(Account, line.account_id)
        assert account is not None
        debit, credit = totals.get(account.code, (Decimal("0"), Decimal("0")))
        totals[account.code] = (debit + dec(line.debit), credit + dec(line.credit))
    return totals


# ---------------------------------------------------------------------------
# O2C-18 / O2C-19 / O2C-20 allocation core
# ---------------------------------------------------------------------------


def test_O2C_18_allocation_is_reservation_not_movement(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)  # qty 5
    acknowledge_ok(admin_client, order["id"])

    rows = active_allocations(admin_client, order["id"])
    assert len(rows) == 1
    assert dec(rows[0]["quantity"]) == Decimal("5")
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.on_hand) == Decimal("10")
    assert dec(balance.allocated) == Decimal("5")
    # Allocation wrote no StockLog row: only the receipt IN is logged.
    so_session.expire_all()
    logs = list(
        so_session.execute(
            select(StockLog).where(StockLog.product_id == uuid.UUID(w["product"]["id"]))
        )
        .scalars()
        .all()
    )
    assert [log.movement_type for log in logs] == ["IN"]


def test_O2C_19_single_location_first_then_zone_rack_shelf_split(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="3", location_key="loc_a")  # zone A: 3
    stock_in(admin_client, w, quantity="10", location_key="loc_b")  # zone B: 10

    # 8 cannot be covered by zone-A-first (3), so the single-location rule
    # picks zone B for the full quantity.
    order8 = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="8")])
    acknowledge_ok(admin_client, order8["id"])
    rows8 = active_allocations(admin_client, order8["id"])
    assert len(rows8) == 1
    assert rows8[0]["location_id"] == w["loc_b"]["id"]
    assert dec(rows8[0]["quantity"]) == Decimal("8")

    # Release it, then 11 must split in zone order: A 3 + B 8.
    release = admin_client.post(
        f"/api/v1/allocations/{rows8[0]['id']}/release",
        json={},
        headers=idempotency_headers(),
    )
    assert release.status_code == 200, release.text
    order11 = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="11")])
    acknowledge_ok(admin_client, order11["id"])
    rows11 = active_allocations(admin_client, order11["id"])
    assert {row["location_id"]: dec(row["quantity"]) for row in rows11} == {
        w["loc_a"]["id"]: Decimal("3"),
        w["loc_b"]["id"]: Decimal("8"),
    }


def test_O2C_19_lot_tracked_uses_fefo_or_fifo(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    # FEFO: earliest expiry wins even though it was received second.
    fefo_product = make_product(
        admin_client,
        sku="LOT-FEFO-1",
        vat_code_id=w["vat"]["id"],
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
        retail_price="10.0000",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=fefo_product["id"],
        lot_number="LOT-LATE",
        expiry_date="2999-01-01",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=fefo_product["id"],
        lot_number="LOT-EARLY",
        expiry_date="2027-06-01",
    )
    fefo_order = standard_so(
        admin_client,
        w,
        lines=[line_payload(fefo_product["id"], quantity="5")],
    )
    acknowledge_ok(admin_client, fefo_order["id"])
    fefo_rows = active_allocations(admin_client, fefo_order["id"])
    assert [row["lot_number"] for row in fefo_rows] == ["LOT-EARLY"]

    # FIFO: earliest received wins.
    fifo_product = make_product(
        admin_client,
        sku="LOT-FIFO-1",
        vat_code_id=w["vat"]["id"],
        lot_tracked=True,
        lot_policy="FIFO",
        retail_price="10.0000",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=fifo_product["id"],
        lot_number="LOT-FIRST",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=fifo_product["id"],
        lot_number="LOT-SECOND",
    )
    fifo_order = standard_so(
        admin_client,
        w,
        lines=[line_payload(fifo_product["id"], quantity="5")],
    )
    acknowledge_ok(admin_client, fifo_order["id"])
    fifo_rows = active_allocations(admin_client, fifo_order["id"])
    assert [row["lot_number"] for row in fifo_rows] == ["LOT-FIRST"]


def test_O2C_19_serial_tracked_reserves_specific_serials(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    serial_product = make_product(
        admin_client,
        sku="SER-001",
        vat_code_id=w["vat"]["id"],
        serial_tracked=True,
        retail_price="25.0000",
    )
    post_stock_in(
        admin_client,
        warehouse_id=w["warehouse"]["id"],
        lines=[
            {
                "product_id": serial_product["id"],
                "location_id": w["loc_a"]["id"],
                "quantity": "1",
                "unit_cost": "4.0000",
                "serial_number": "SN-001",
            },
            {
                "product_id": serial_product["id"],
                "location_id": w["loc_a"]["id"],
                "quantity": "1",
                "unit_cost": "4.0000",
                "serial_number": "SN-002",
            },
        ],
    )
    order = standard_so(
        admin_client,
        w,
        lines=[line_payload(serial_product["id"], quantity="2")],
    )
    acknowledge_ok(admin_client, order["id"])
    rows = active_allocations(admin_client, order["id"])
    assert {row["serial_number"] for row in rows} == {"SN-001", "SN-002"}
    assert all(dec(row["quantity"]) == Decimal("1") for row in rows)
    assert all(row["lot_id"] is not None for row in rows)

    # Dispatching consumes the specific serials.
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert dispatched["status"] == "DISPATCHED"
    assert get_so(admin_client, order["id"])["status"] == 60


def test_O2C_20_allocation_never_exceeds_location_available(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="8")])
    body = acknowledge_ok(admin_client, order["id"])
    assert body["allocation_allocated_lines"] == 1
    assert body["allocation_shortfall_lines"] == 1
    rows = active_allocations(admin_client, order["id"])
    assert sum(dec(row["quantity"]) for row in rows) == Decimal("5")
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.allocated) == Decimal("5")
    assert dec(balance.on_hand) - dec(balance.allocated) == Decimal("0")


def _run_allocation_race(
    platform_engine: Engine,
    order_ids: list[str],
) -> list[Any]:
    errors: list[Any] = []

    def worker(order_id: str) -> None:
        try:
            with Session(platform_engine, expire_on_commit=False) as session:
                AllocationService(session).allocate_for_order("admin", uuid.UUID(order_id))
                session.commit()
        except Exception as exc:  # collected and asserted by the caller
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(order_id,)) for order_id in order_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=120)
    assert all(not thread.is_alive() for thread in threads)
    return errors


def test_O2C_20_concurrent_allocation_does_not_oversell(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    first = standard_so(admin_client, w)  # qty 5 each
    second = standard_so(admin_client, w)
    acknowledge_ok(admin_client, first["id"])  # allocates 5 - release to race fairly
    acknowledge_ok(admin_client, second["id"])  # shortfall at ack, status 30
    # Both orders raced from a clean slate: release the first allocation.
    for row in active_allocations(admin_client, first["id"]):
        released = admin_client.post(
            f"/api/v1/allocations/{row['id']}/release",
            json={},
            headers=idempotency_headers(),
        )
        assert released.status_code == 200, released.text
    errors = _run_allocation_race(platform_engine, [first["id"], second["id"]])
    assert errors == []
    total = sum(
        dec(row["quantity"])
        for order_id in (first["id"], second["id"])
        for row in active_allocations(admin_client, order_id)
    )
    assert total == Decimal("5")
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.allocated) == Decimal("5")


def test_O2C_20_concurrent_two_allocations_race_one_balance(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    """Step-9 race: two 4-unit allocations against one 5-unit balance."""

    w = fulfil_world(admin_client, so_session)
    first = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="4")])
    second = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="4")])
    acknowledge_ok(admin_client, first["id"])  # no stock yet: both shortfall at 30
    acknowledge_ok(admin_client, second["id"])
    stock_in(admin_client, w, quantity="5")
    errors = _run_allocation_race(platform_engine, [first["id"], second["id"]])
    assert errors == []
    per_order = [
        sum(dec(row["quantity"]) for row in active_allocations(admin_client, oid))
        for oid in (first["id"], second["id"])
    ]
    assert all(value <= Decimal("4") for value in per_order)
    assert sum(per_order, Decimal("0")) == Decimal("5")


def test_O2C_21_line_allocation_state_is_derived(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="3")
    order = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="5")])
    acknowledge_ok(admin_client, order["id"])
    rows = get_allocations(admin_client, order["id"])
    assert rows[0]["line_allocation_state"] == "partially allocated"

    so_session.expire_all()
    line = so_session.execute(
        select(SalesOrderLine).where(SalesOrderLine.sales_order_id == uuid.UUID(order["id"]))
    ).scalar_one()
    assert derived_allocation_state(line) == "partially allocated"

    # Release: derived state falls back to unallocated with no stored flag.
    released = admin_client.post(
        f"/api/v1/allocations/{rows[0]['id']}/release",
        json={},
        headers=idempotency_headers(),
    )
    assert released.status_code == 200, released.text
    stock_in(admin_client, w, quantity="10")
    allocate_ok(admin_client, order["id"])
    rows = active_allocations(admin_client, order["id"])
    assert rows[0]["line_allocation_state"] == "fully allocated"
    so_session.expire_all()
    fresh_line = so_session.get(SalesOrderLine, line.id)
    assert fresh_line is not None
    assert derived_allocation_state(fresh_line) == "fully allocated"
    # The state is not a stored column: it follows the counters exactly.
    assert dec(fresh_line.quantity_allocated) == Decimal("5")


def test_O2C_22_release_returns_quantity_to_available(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    row = active_allocations(admin_client, order["id"])[0]

    released = admin_client.post(
        f"/api/v1/allocations/{row['id']}/release",
        json={"reason": "Customer changed mind."},
        headers=idempotency_headers(),
    )
    assert released.status_code == 200, released.text
    body = released.json()
    assert body["state"] == "RELEASED"
    assert body["released_by"] == "admin"
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.allocated) == Decimal("0")
    assert dec(balance.on_hand) == Decimal("10")
    fetched = get_so(admin_client, order["id"])
    assert dec(fetched["lines"][0]["quantity_allocated"]) == Decimal("0")


def test_O2C_22_cancel_in_acknowledged_releases_all_allocations(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    assert active_allocations(admin_client, order["id"])

    cancelled = command(admin_client, order["id"], "cancel", {"reason": "Customer withdrew."})
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == 99
    rows = get_allocations(admin_client, order["id"])
    assert rows and all(row["state"] == "RELEASED" for row in rows)
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.allocated) == Decimal("0")


def test_O2C_23_edit_preserves_fulfilled_and_reallocates_increase(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10", unit_cost="2.0000")
    order = standard_so(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="8")])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    pick_ok(
        admin_client,
        shipment["id"],
        [
            {
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity_picked": "5",
                "short_pick_reason": "Pick face short.",
            }
        ],
    )
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    after_ship = get_so(admin_client, order["id"])
    assert after_ship["status"] == 40
    assert dec(after_ship["lines"][0]["quantity_fulfilled"]) == Decimal("5")
    line_id = after_ship["lines"][0]["id"]

    # Edit at 40: grow 8 -> 10; fulfilled 5 is preserved and the increase
    # (open 5) is re-allocated from the 5 remaining on hand.
    grown = patch_ok(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=line_id, quantity="10")]},
    )
    assert grown["status"] == 40
    assert dec(grown["lines"][0]["quantity"]) == Decimal("10")
    assert dec(grown["lines"][0]["quantity_fulfilled"]) == Decimal("5")
    assert dec(grown["lines"][0]["quantity_allocated"]) == Decimal("5")
    active = active_allocations(admin_client, order["id"])
    assert len(active) == 1
    assert dec(active[0]["quantity"]) == Decimal("5")


def test_O2C_23_shipped_order_is_not_editable(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert get_so(admin_client, order["id"])["status"] == 60

    from app.tests.sales.test_sales_orders import patch_so

    current = get_so(admin_client, order["id"])
    response = patch_so(
        admin_client,
        order["id"],
        {"lines": [line_payload(w["product"]["id"], id=current["lines"][0]["id"], quantity="6")]},
        etag=f'"{current["version"]}"',
    )
    assert response.status_code == 409


# ---------------------------------------------------------------------------
# O2C-25..28 fulfilment, picking, packing, dispatch
# ---------------------------------------------------------------------------


def test_O2C_25_dispatch_posts_stock_out_per_warehouse(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5", unit_cost="2.0000")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    assert dispatched["stock_document_id"] is not None
    so_session.expire_all()
    from app.domains.inventory.stock.models import StockDocument

    document = so_session.get(StockDocument, uuid.UUID(dispatched["stock_document_id"]))
    assert document is not None
    assert document.document_type == "OUT"
    assert document.status == "POSTED"
    assert document.warehouse_id == uuid.UUID(w["warehouse"]["id"])
    assert document.source_type == "SHIPMENT"
    stock_document = admin_client.get(f"/api/v1/stock/documents/{dispatched['stock_document_id']}")
    assert stock_document.status_code == 200, stock_document.text
    stock_body = stock_document.json()
    assert stock_body["source_type"] == "SHIPMENT"
    assert stock_body["source_id"] == shipment["id"]
    assert stock_body["source_document_number"] == shipment["document_number"]
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.on_hand) == Decimal("0")
    assert dec(balance.allocated) == Decimal("0")


def test_O2C_26_short_pick_releases_unfulfilled_and_leaves_backorder(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]

    picked = pick_ok(
        admin_client,
        shipment["id"],
        [
            {
                "shipment_line_id": shipment["lines"][0]["id"],
                "quantity_picked": "2",
                "short_pick_reason": "Damaged in pick face.",
            }
        ],
    )
    line = picked["lines"][0]
    assert dec(line["quantity_picked"]) == Decimal("2")
    assert line["short_pick_reason"] == "Damaged in pick face."
    # The unfulfilled 3 returned to available; the line stays open (backorder).
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.allocated) == Decimal("2")
    fetched = get_so(admin_client, order["id"])
    assert dec(fetched["lines"][0]["quantity_allocated"]) == Decimal("2")
    assert dec(fetched["lines"][0]["quantity_fulfilled"]) == Decimal("0")

    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert dispatched["status"] == "DISPATCHED"
    after = get_so(admin_client, order["id"])
    assert dec(after["lines"][0]["quantity_fulfilled"]) == Decimal("2")
    assert after["status"] == 40  # remainder backordered, not shipped-complete


def test_O2C_27_shipment_records_carrier_tracking_and_dispatch_date(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    # Delivery defaults from the SO (customer postal, X-33).
    assert shipment["delivery_postcode"] == "AB1 2CD"
    assert shipment["delivery_country_code"] == "GB"

    dispatched = dispatch_ok(
        admin_client,
        shipment["id"],
        {
            "carrier": "DHL",
            "tracking_number": "TRK-12345",
            "dispatch_date": "2026-12-14",
        },
    )
    assert dispatched["carrier"] == "DHL"
    assert dispatched["tracking_number"] == "TRK-12345"
    assert dispatched["dispatch_date"] == "2026-12-14"
    assert dispatched["document_number"].startswith("SHP-")
    fetched = get_shipment(admin_client, shipment["id"])
    assert fetched["carrier"] == "DHL"


def test_O2C_27_shipment_is_invoiceable_only_when_dispatched(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    assert shipment["status"] == "PACKED"
    assert shipment["is_invoiceable"] is False  # packed, not invoiceable

    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert dispatched["status"] == "DISPATCHED"
    assert dispatched["is_invoiceable"] is True


def test_O2C_28_partial_shipment_stays_40_and_all_dispatched_reaches_60(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    second_product = make_product(
        admin_client,
        sku="SKU-002",
        vat_code_id=w["vat"]["id"],
        retail_price="7.0000",
        gross_weight_kg="1.000",
    )
    stock_in(admin_client, w, quantity="5")
    stock_in(admin_client, w, quantity="5", product_id=second_product["id"])
    order = standard_so(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(second_product["id"], quantity="5"),
        ],
    )
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    assert len(shipment["lines"]) == 2
    pick_ok(
        admin_client,
        shipment["id"],
        [
            {"shipment_line_id": shipment["lines"][0]["id"], "quantity_picked": "5"},
            {
                "shipment_line_id": shipment["lines"][1]["id"],
                "quantity_picked": "0",
                "short_pick_reason": "Nothing at pick face.",
            },
        ],
    )
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    partial = get_so(admin_client, order["id"])
    assert partial["status"] == 40  # partial shipment stays Allocated

    allocate_ok(admin_client, order["id"])
    second_shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatch_ok(admin_client, second_shipment["id"], {"carrier": "DPD"})
    complete = get_so(admin_client, order["id"])
    assert complete["status"] == 60
    assert all(dec(line["quantity_fulfilled"]) == Decimal("5") for line in complete["lines"])


def test_O2C_32_backorder_auto_allocates_on_receipt_by_required_date(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    supplier = create_supplier(admin_client)
    # The shared product must carry a BOTH-side VAT code so the same product
    # can sit on both the sales order (SALES) and the purchase order.
    both_vat = make_vat(admin_client, code="BOTH20", applies_to="BOTH")
    so_session.expire_all()
    product_row = so_session.get(Product, uuid.UUID(w["product"]["id"]))
    assert product_row is not None
    product_row.vat_code_id = uuid.UUID(both_vat["id"])
    so_session.commit()
    # Late-required order created first: priority must follow required date.
    late = standard_so(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="5")],
        required_date="2026-12-27",
    )
    acknowledge_ok(admin_client, late["id"])
    early = standard_so(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="5")],
        required_date="2026-12-20",
    )
    acknowledge_ok(admin_client, early["id"])
    assert active_allocations(admin_client, early["id"]) == []
    assert active_allocations(admin_client, late["id"]) == []

    po_response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": supplier["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                {
                    "product_id": w["product"]["id"],
                    "quantity": "5",
                    "unit_cost": "10.0000",
                    "expected_date": (date.today() + timedelta(days=30)).isoformat(),
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert po_response.status_code == 201, po_response.text
    po = po_response.json()
    confirmed = po_command(admin_client, po["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text

    receipt = admin_client.post(
        "/api/v1/goods-receipts",
        json={
            "purchase_order_id": po["id"],
            "receipt_date": "2026-12-14",
            "lines": [
                {
                    "purchase_order_line_id": po["lines"][0]["id"],
                    "quantity": "5",
                    "location_id": w["loc_a"]["id"],
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert receipt.status_code == 201, receipt.text

    early_rows = active_allocations(admin_client, early["id"])
    assert len(early_rows) == 1
    assert dec(early_rows[0]["quantity"]) == Decimal("5")
    assert active_allocations(admin_client, late["id"]) == []
    late_fetched = get_so(admin_client, late["id"])
    assert dec(late_fetched["lines"][0]["quantity_allocated"]) == Decimal("0")


def test_P2I_19_out_respects_sellable_availability(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])  # allocates all 5: available 0

    response = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "OUT",
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                {
                    "product_id": w["product"]["id"],
                    "location_id": w["loc_a"]["id"],
                    "quantity": "1",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    balance = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    assert balance is not None
    assert dec(balance.on_hand) == Decimal("5")


def test_P2I_20_internal_move_is_atomic(admin_client: TestClient, so_session: Session) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    response = admin_client.post(
        "/api/v1/stock/movements",
        json={
            "movement_type": "MOVE",
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                {
                    "product_id": w["product"]["id"],
                    "source_location_id": w["loc_a"]["id"],
                    "destination_location_id": w["loc_b"]["id"],
                    "quantity": "2",
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    source = balance_row(so_session, product_id=w["product"]["id"], location_id=w["loc_a"]["id"])
    destination = balance_row(
        so_session, product_id=w["product"]["id"], location_id=w["loc_b"]["id"]
    )
    assert source is not None and destination is not None
    assert dec(source.on_hand) == Decimal("3")
    assert dec(destination.on_hand) == Decimal("2")
    so_session.expire_all()
    move_logs = list(
        so_session.execute(
            select(StockLog).where(
                StockLog.product_id == uuid.UUID(w["product"]["id"]),
                StockLog.movement_type == "MOVE",
            )
        )
        .scalars()
        .all()
    )
    assert len(move_logs) == 2  # source and destination logs, atomically


def test_R2R_15_cogs_posts_at_shipment_at_wac(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10", unit_cost="2.5000")  # WAC 2.5
    order = standard_so(admin_client, w)  # qty 5
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    # Nothing posts at packing/creation time.
    assert journals_for_shipment(so_session, shipment["id"]) == []

    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    journals = journals_for_shipment(so_session, shipment["id"])
    assert len(journals) == 1
    totals = journal_account_totals(so_session, journals[0])
    assert totals["5100"] == (Decimal("12.50"), Decimal("0.00"))  # Dr COGS 5 x 2.50
    assert totals["1300"] == (Decimal("0.00"), Decimal("12.50"))  # Cr Inventory
    assert dispatched["journal_entry_id"] == str(journals[0].id)


def test_R2R_15_one_journal_per_shipment(admin_client: TestClient, so_session: Session) -> None:
    w = fulfil_world(admin_client, so_session)
    second_product = make_product(
        admin_client,
        sku="SKU-003",
        vat_code_id=w["vat"]["id"],
        retail_price="7.0000",
    )
    stock_in(admin_client, w, quantity="5", unit_cost="2.0000")
    stock_in(admin_client, w, quantity="4", unit_cost="3.0000", product_id=second_product["id"])
    order = standard_so(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(second_product["id"], quantity="4"),
        ],
    )
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    journals = journals_for_shipment(so_session, shipment["id"])
    assert len(journals) == 1  # one journal per shipment, lines grouped
    totals = journal_account_totals(so_session, journals[0])
    assert totals["5100"][0] == Decimal("22.00")  # 5x2 + 4x3
    assert totals["1300"][1] == Decimal("22.00")
    so_session.expire_all()
    entry = so_session.get(JournalEntry, journals[0].id)
    assert entry is not None
    assert dec(entry.total_debit) == dec(entry.total_credit) == Decimal("22.00")


def test_X_27_shipment_line_references_sales_order_line(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    so_line_id = order["lines"][0]["id"]
    allocation = active_allocations(admin_client, order["id"])[0]

    shipment = create_shipment_ok(admin_client, order["id"])[0]
    line = shipment["lines"][0]
    assert line["sales_order_line_id"] == so_line_id
    assert line["sales_order_id"] == order["id"]
    assert line["sales_order_allocation_id"] == allocation["id"]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert dispatched["lines"][0]["sales_order_line_id"] == so_line_id


def test_X_28_shipment_charge_recalculates_on_shipped_quantity(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    weight_charge = make_charge_definition(
        admin_client,
        code="FR-W-16",
        basis="WEIGHT",
        applies_per="SHIPMENT",
        rate="1.5000",
        vat_code_id=w["vat"]["id"],
    )
    order_charge = make_charge_definition(
        admin_client,
        code="FR-O-16",
        basis="FLAT",
        applies_per="ORDER",
        rate="9.0000",
        vat_code_id=w["vat"]["id"],
    )
    stock_in(admin_client, w, quantity="5", unit_cost="2.0000")
    order = standard_so(
        admin_client,
        w,
        charges=[
            {"charge_definition_id": weight_charge["id"]},
            {"charge_definition_id": order_charge["id"]},
        ],
    )
    so_charges = {
        row["definition_code"]: row for row in get_so(admin_client, order["id"])["charges"]
    }
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    packages = admin_client.post(
        f"/api/v1/shipments/{shipment['id']}/packages",
        json={"packages": [{"weight_kg": "7.000"}]},
        headers=idempotency_headers(),
    )
    assert packages.status_code == 200, packages.text
    assert dec(packages.json()["packages"][0]["weight_kg"]) == Decimal("7.000")

    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert len(dispatched["charges"]) == 1  # only the SHIPMENT-level charge
    charge = dispatched["charges"][0]
    # Packed weight (7 kg) drives the recalculation, not the ordered basis.
    assert dec(charge["basis_quantity"]) == Decimal("7")
    assert dec(charge["amount"]) == Decimal("10.50")
    assert charge["source_charge_id"] == so_charges["FR-W-16"]["id"]
    # Order-level charge untouched.
    after = {row["definition_code"]: row for row in get_so(admin_client, order["id"])["charges"]}
    assert dec(after["FR-O-16"]["amount"]) == Decimal("9.00")
    # No GL for the charge at shipment: the only journal is COGS (5 x 2).
    journals = journals_for_shipment(so_session, shipment["id"])
    assert len(journals) == 1
    totals = journal_account_totals(so_session, journals[0])
    assert totals["5100"][0] == Decimal("10.00")
    assert set(totals) == {"5100", "1300"}


def test_GLD_08_non_stock_line_is_never_allocated_or_shipped(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = create_so(
        admin_client,
        {
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="5"),
                line_payload(w["service_product"]["id"], quantity="1"),
                line_payload(w["charge_product"]["id"], quantity="2"),
            ],
        },
    )
    acknowledge_ok(admin_client, order["id"])
    rows = get_allocations(admin_client, order["id"])
    assert [row["sales_order_line_id"] for row in rows] == [order["lines"][0]["id"]]

    shipment = create_shipment_ok(admin_client, order["id"])[0]
    assert len(shipment["lines"]) == 1
    assert shipment["lines"][0]["sales_order_line_id"] == order["lines"][0]["id"]
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    after = get_so(admin_client, order["id"])
    # Header follows the stock line; non-stock lines stay untouched.
    assert after["status"] == 60
    for line in after["lines"][1:]:
        assert dec(line["quantity_allocated"]) == Decimal("0")
        assert dec(line["quantity_fulfilled"]) == Decimal("0")


# ---------------------------------------------------------------------------
# Extras
# ---------------------------------------------------------------------------


def test_expired_and_qc_lots_are_not_allocated(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    product = make_product(
        admin_client,
        sku="LOT-BAD-1",
        vat_code_id=w["vat"]["id"],
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
        retail_price="10.0000",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=product["id"],
        lot_number="LOT-EXPIRED",
        expiry_date="2020-01-01",
    )
    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=product["id"],
        lot_number="LOT-QC",
        expiry_date="2999-01-01",
    )
    so_session.expire_all()
    qc_lot = so_session.execute(
        select(InventoryLot).where(InventoryLot.lot_number == "LOT-QC")
    ).scalar_one()
    qc_lot.status = "QC_HOLD"
    so_session.commit()

    order = standard_so(admin_client, w, lines=[line_payload(product["id"], quantity="5")])
    acknowledge_ok(admin_client, order["id"])
    assert active_allocations(admin_client, order["id"]) == []

    stock_in(
        admin_client,
        w,
        quantity="5",
        product_id=product["id"],
        lot_number="LOT-OK",
        expiry_date="2999-01-01",
    )
    allocate_ok(admin_client, order["id"])
    rows = active_allocations(admin_client, order["id"])
    assert [row["lot_number"] for row in rows] == ["LOT-OK"]


def test_default_location_is_tried_first(admin_client: TestClient, so_session: Session) -> None:
    w = fulfil_world(admin_client, so_session)
    loc_z = create_location(
        client=admin_client,
        warehouse_id=w["warehouse"]["id"],
        code="Z-99",
        zone="Z",
        rack="9",
        shelf="9",
    )
    stock_in(admin_client, w, quantity="10", location_key="loc_a")
    post_stock_in(
        admin_client,
        warehouse_id=w["warehouse"]["id"],
        lines=[
            {
                "product_id": w["product"]["id"],
                "location_id": loc_z["id"],
                "quantity": "10",
                "unit_cost": "2.0000",
            }
        ],
    )
    so_session.expire_all()
    from app.domains.warehouse.models import ProductWarehouse

    link_row = so_session.execute(
        select(ProductWarehouse).where(ProductWarehouse.product_id == uuid.UUID(w["product"]["id"]))
    ).scalar_one()
    link_row.default_location_id = uuid.UUID(loc_z["id"])
    so_session.commit()

    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    rows = active_allocations(admin_client, order["id"])
    assert len(rows) == 1
    assert rows[0]["location_id"] == loc_z["id"]  # default beats zone order


def test_sales_uom_conversion_drives_stock_allocation(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    case_uom = create_uom(admin_client, code="CASE", precision=0)
    product = make_product(
        admin_client,
        sku="CASE-001",
        vat_code_id=w["vat"]["id"],
        sales_uom_id=case_uom["id"],
        sales_uom_conversion="12.0000",
        retail_price="120.0000",
    )
    stock_in(admin_client, w, quantity="24", product_id=product["id"])
    order = standard_so(admin_client, w, lines=[line_payload(product["id"], quantity="2")])
    acknowledge_ok(admin_client, order["id"])
    rows = active_allocations(admin_client, order["id"])
    assert len(rows) == 1
    assert dec(rows[0]["quantity"]) == Decimal("24")  # 2 cases x 12 stock units
    fetched = get_so(admin_client, order["id"])
    assert dec(fetched["lines"][0]["quantity_allocated"]) == Decimal("2")

    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    after = get_so(admin_client, order["id"])
    assert dec(after["lines"][0]["quantity_fulfilled"]) == Decimal("2")
    assert after["status"] == 60


def test_multi_warehouse_order_creates_two_shipments_and_outs(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    warehouse2 = create_warehouse(admin_client, code="WH-2")
    loc_c = create_location(
        client=admin_client, warehouse_id=warehouse2["id"], code="C-01", zone="C"
    )
    link2 = admin_client.post(
        "/api/v1/product-warehouses",
        json={
            "product_id": w["product"]["id"],
            "warehouse_id": warehouse2["id"],
        },
        headers=idempotency_headers(),
    )
    assert link2.status_code == 201, link2.text

    order = standard_so(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="3"),
            line_payload(w["product"]["id"], quantity="3"),
        ],
    )
    acknowledge_ok(admin_client, order["id"])  # no stock yet: shortfall

    so_session.expire_all()
    line2 = (
        so_session.execute(
            select(SalesOrderLine)
            .where(SalesOrderLine.sales_order_id == uuid.UUID(order["id"]))
            .order_by(SalesOrderLine.line_number)
        )
        .scalars()
        .all()[1]
    )
    line2.warehouse_id = uuid.UUID(warehouse2["id"])
    so_session.commit()

    stock_in(admin_client, w, quantity="3", unit_cost="2.0000")
    post_stock_in(
        admin_client,
        warehouse_id=warehouse2["id"],
        lines=[
            {
                "product_id": w["product"]["id"],
                "location_id": loc_c["id"],
                "quantity": "3",
                "unit_cost": "2.0000",
            }
        ],
    )
    allocate_ok(admin_client, order["id"])

    shipments = create_shipment_ok(admin_client, order["id"])
    assert len(shipments) == 2
    assert {row["warehouse_id"] for row in shipments} == {
        w["warehouse"]["id"],
        warehouse2["id"],
    }
    for shipment in shipments:
        dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    so_session.expire_all()
    from app.domains.inventory.stock.models import StockDocument

    out_docs = list(
        so_session.execute(
            select(StockDocument).where(
                StockDocument.document_type == "OUT",
                StockDocument.source_type == "SHIPMENT",
            )
        )
        .scalars()
        .all()
    )
    assert len(out_docs) == 2
    assert {str(doc.warehouse_id) for doc in out_docs} == {
        w["warehouse"]["id"],
        warehouse2["id"],
    }
    assert get_so(admin_client, order["id"])["status"] == 60


def test_fulfilment_permissions(
    admin_client: TestClient, so_session: Session, platform_engine: Engine
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]

    create_user(
        so_session,
        login="fulviewer",
        password=PASSWORD,
        permission_codes=[
            "dashboard:view",
            "sales:order:view",
            "sales:allocation:view",
            "sales:shipment:view",
        ],
    )
    sign_in(admin_client, platform_engine, "fulviewer", PASSWORD)
    assert admin_client.get(f"/api/v1/sales-orders/{order['id']}/allocations").status_code == 200
    assert admin_client.get("/api/v1/shipments").status_code == 200
    allocate = admin_client.post(
        f"/api/v1/sales-orders/{order['id']}/allocate",
        json={},
        headers=idempotency_headers(),
    )
    assert allocate.status_code == 403
    dispatch = admin_client.post(
        f"/api/v1/shipments/{shipment['id']}/dispatch",
        json={"carrier": "DPD"},
        headers=idempotency_headers(),
    )
    assert dispatch.status_code == 403
    create = admin_client.post(
        "/api/v1/shipments",
        json={"sales_order_id": order["id"]},
        headers=idempotency_headers(),
    )
    assert create.status_code == 403


def test_allocation_write_records_no_stock_log_row_counts(
    admin_client: TestClient, so_session: Session
) -> None:
    """Guard: allocate/release churn leaves exactly the IN + OUT logs."""

    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="10")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    allocation_id = active_allocations(admin_client, order["id"])[0]["id"]
    released = admin_client.post(
        f"/api/v1/allocations/{allocation_id}/release",
        json={},
        headers=idempotency_headers(),
    )
    assert released.status_code == 200, released.text
    so_session.expire_all()
    movements = list(
        so_session.execute(
            select(StockLog.movement_type).where(
                StockLog.product_id == uuid.UUID(w["product"]["id"])
            )
        )
        .scalars()
        .all()
    )
    assert movements == ["IN"]


def test_pick_barcode_scan_validates_product(admin_client: TestClient, so_session: Session) -> None:
    w = fulfil_world(admin_client, so_session)
    barcode = admin_client.post(
        f"/api/v1/products/{w['product']['id']}/barcodes",
        json={"barcode": "BC-001"},
        headers=idempotency_headers(),
    )
    assert barcode.status_code == 201, barcode.text
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    line_id = shipment["lines"][0]["id"]

    unknown = admin_client.post(
        f"/api/v1/shipments/{shipment['id']}/pick",
        json={"lines": [{"shipment_line_id": line_id, "quantity_picked": "5", "barcode": "NOPE"}]},
        headers=idempotency_headers(),
    )
    assert unknown.status_code == 422, unknown.text

    picked = pick_ok(
        admin_client,
        shipment["id"],
        [{"shipment_line_id": line_id, "quantity_picked": "5", "barcode": "BC-001"}],
    )
    assert picked["lines"][0]["scanned_barcode"] == "BC-001"


def test_volume_shipment_charge_uses_packed_dimensions(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    volume_charge = make_charge_definition(
        admin_client,
        code="FR-V-16",
        basis="VOLUME",
        applies_per="SHIPMENT",
        rate="10.0000",
        vat_code_id=w["vat"]["id"],
    )
    stock_in(admin_client, w, quantity="5", unit_cost="2.0000")
    order = standard_so(admin_client, w, charges=[{"charge_definition_id": volume_charge["id"]}])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    packed = admin_client.post(
        f"/api/v1/shipments/{shipment['id']}/packages",
        json={
            "packages": [
                {"weight_kg": "3.000", "length_m": "2.000", "width_m": "0.500", "height_m": "0.500"}
            ]
        },
        headers=idempotency_headers(),
    )
    assert packed.status_code == 200, packed.text
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    assert len(dispatched["charges"]) == 1
    # Packed volume 2 x 0.5 x 0.5 = 0.5 m3 at rate 10 beats the product basis.
    assert dispatched["charges"][0]["basis_quantity"] == "0.5000" or dec(
        dispatched["charges"][0]["basis_quantity"]
    ) == Decimal("0.5")
    assert dec(dispatched["charges"][0]["amount"]) == Decimal("5.00")


def test_fulfilled_allocation_cannot_be_released_or_red_dispatched(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    stock_in(admin_client, w, quantity="5")
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])
    allocation_id = active_allocations(admin_client, order["id"])[0]["id"]
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})

    release = admin_client.post(
        f"/api/v1/allocations/{allocation_id}/release",
        json={},
        headers=idempotency_headers(),
    )
    assert release.status_code == 409, release.text
    again = admin_client.post(
        f"/api/v1/shipments/{shipment['id']}/dispatch",
        json={"carrier": "DPD"},
        headers=idempotency_headers(),
    )
    assert again.status_code == 409, again.text
    # List filters: status + search hit the dispatched shipment.
    listed = admin_client.get("/api/v1/shipments", params={"status": "DISPATCHED"})
    assert listed.status_code == 200, listed.text
    assert listed.json()["pagination"]["total"] == 1
    bad_status = admin_client.get("/api/v1/shipments", params={"status": "BOGUS"})
    assert bad_status.status_code == 422


def test_create_shipment_without_allocations_is_rejected(
    admin_client: TestClient, so_session: Session
) -> None:
    w = fulfil_world(admin_client, so_session)
    order = standard_so(admin_client, w)
    acknowledge_ok(admin_client, order["id"])  # no stock: full shortfall
    response = admin_client.post(
        "/api/v1/shipments",
        json={"sales_order_id": order["id"]},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
