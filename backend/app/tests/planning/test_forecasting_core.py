"""Feature 18 chunk 2: forecasts, accuracy, effective ROP and position."""

from __future__ import annotations

import calendar
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.domains.planning.service import InventoryPositionService
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.planning.helpers import (
    add_months,
    dec,
    ea_uom,
    forecast_payload,
    get_policy,
    insert_receipt,
    insert_sales_order,
    insert_shipment,
    link_product,
    make_location,
    make_product_warehouse,
    monday_of,
    month_start,
    patch_policy_ok,
    post_forecast_ok,
    post_forecast_response,
    set_balance,
    set_on_order,
)


def test_P2I_01_forecast_unique_per_product_warehouse_period(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I01-U", code="WH-P2I01-U"
    )
    start = month_start()

    created = post_forecast_response(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=start,
            quantity="100",
            confidence=80,
        ),
    )
    assert created.status_code == 201, created.text
    first = created.json()

    updated = post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=start,
            quantity="120",
            confidence=80,
        ),
    )
    assert updated["id"] == first["id"]
    assert updated["version"] == first["version"] + 1
    assert dec(updated["quantity"]) == Decimal("120")

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()["data"]] == [first["id"]]

    _product_b, warehouse_b = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I01-U2", code="WH-P2I01-U2"
    )
    other = post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse_b["id"],
            period_start=start,
            quantity="5",
        ),
    )
    assert other["id"] != first["id"]

    actions = (
        masterdata_session.execute(
            text("SELECT action FROM audit_event WHERE entity_id = :entity_id ORDER BY id"),
            {"entity_id": first["id"]},
        )
        .scalars()
        .all()
    )
    assert actions == ["planning.forecast_created", "planning.forecast_updated"]


def test_P2I_01_forecast_quantity_and_confidence_are_validated(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I01-V", code="WH-P2I01-V"
    )
    base = forecast_payload(
        product_id=product["id"],
        warehouse_id=warehouse["id"],
        period_start=month_start(),
        quantity="10",
        confidence=50,
    )
    tuesday = monday_of() + timedelta(days=1)
    cases: list[tuple[dict[str, object], str]] = [
        ({**base, "quantity": "-1"}, "quantity"),
        ({**base, "confidence": 101}, "confidence"),
        (
            {**base, "period_start": (month_start() + timedelta(days=14)).isoformat()},
            "period_start",
        ),
        (
            {**base, "period_type": "WEEK", "period_start": tuesday.isoformat()},
            "period_start",
        ),
        ({**base, "quantity": "1.5"}, "quantity"),
        ({**base, "product_id": str(uuid.uuid4())}, "product_id"),
        ({**base, "warehouse_id": str(uuid.uuid4())}, "warehouse_id"),
    ]
    for payload, field in cases:
        response = post_forecast_response(admin_client, payload)
        assert response.status_code == 422, (payload, response.text)
        assert response.json()["error"]["details"]["field"] == field, response.text

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.json()["pagination"]["total"] == 0


def test_P2I_01_forecast_patch_bumps_version_only_on_change(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I01-P", code="WH-P2I01-P"
    )
    created = post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=month_start(),
            quantity="10",
            confidence=50,
        ),
    )

    def patch(payload: dict[str, object], version: int):  # type: ignore[no-untyped-def]
        return admin_client.patch(
            f"/api/v1/planning/forecasts/{created['id']}",
            json=payload,
            headers={**idempotency_headers(), "If-Match": f'"{version}"'},
        )

    unchanged = patch({"quantity": "10", "confidence": 50}, created["version"])
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["version"] == created["version"]

    changed = patch({"quantity": "11"}, created["version"])
    assert changed.status_code == 200, changed.text
    assert changed.json()["version"] == created["version"] + 1
    assert dec(changed.json()["quantity"]) == Decimal("11")

    cleared = patch({"confidence": None}, changed.json()["version"])
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["confidence"] is None


def test_forecast_import_partial_success_and_duplicate_rows_upsert(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product_a, warehouse_a = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-IMP-A", code="WH-IMP-A"
    )
    product_b, _warehouse_b = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-IMP-B", code="WH-IMP-B"
    )
    start = month_start().isoformat()
    content = "\n".join(
        [
            "Product_Code,WAREHOUSE_CODE,Period_Type,period_start,QUANTITY,confidence,source",
            f"SKU-IMP-A,WH-IMP-A,MONTH,{start},100,80,",
            f"SKU-UNKNOWN,WH-IMP-A,MONTH,{start},10,50,MANUAL",
            f"SKU-IMP-A,WH-IMP-A,MONTH,{start},120,,STATISTICAL",
            f"SKU-IMP-A,WH-IMP-A,MONTH,{start},120,,STATISTICAL",
            f"SKU-IMP-B,WH-IMP-B,MONTH,{start},50,,",
            "SKU-IMP-B,WH-IMP-B,MONTH,not-a-date,50,,",
            "",
        ]
    ).encode()
    response = admin_client.post(
        "/api/v1/planning/forecasts/import",
        files={"file": ("forecasts.csv", content, "text/csv")},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["created"] == 2, body
    assert body["updated"] == 1, body
    assert body["unchanged"] == 1, body
    assert [item["row"] for item in body["rejected"]] == [3, 7], body
    assert "SKU-UNKNOWN" in body["rejected"][0]["message"]

    listed_a = admin_client.get(
        "/api/v1/planning/forecasts", params={"product_id": product_a["id"]}
    )
    row_a = listed_a.json()["data"][0]
    assert dec(row_a["quantity"]) == Decimal("120")
    assert row_a["confidence"] is None
    assert row_a["source"] == "STATISTICAL"

    listed_b = admin_client.get(
        "/api/v1/planning/forecasts", params={"product_id": product_b["id"]}
    )
    row_b = listed_b.json()["data"][0]
    assert row_b["source"] == "MANUAL"
    assert row_b["confidence"] is None
    assert warehouse_a["code"] == "WH-IMP-A"


def test_forecast_import_missing_header_is_structural_422(admin_client: TestClient) -> None:
    content = b"product_code,warehouse_code,period_type,period_start\nSKU-1,WH-1,MONTH,2026-01-01\n"
    response = admin_client.post(
        "/api/v1/planning/forecasts/import",
        files={"file": ("forecasts.csv", content, "text/csv")},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422, response.text
    details = response.json()["error"]["details"]
    assert "quantity" in details["expected_columns"]
    assert "quantity" in details["missing_columns"]


def test_P2I_02_forecast_accuracy_uses_shipments_not_orders(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I02", code="WH-P2I02"
    )
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    current = month_start()
    following = add_months(current, 1)
    later = add_months(current, 2)
    for start, quantity in ((current, "100"), (following, "50")):
        post_forecast_ok(
            admin_client,
            forecast_payload(
                product_id=product["id"],
                warehouse_id=warehouse["id"],
                period_start=start,
                quantity=quantity,
            ),
        )
    # Ordered 100 (would be a perfect forecast match), shipped only 80.
    order_id, line_id, allocation_id = insert_sales_order(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="100",
        allocated_entered="80",
        allocation_stock="80",
    )
    assert allocation_id is not None
    dispatch_day = current + timedelta(days=9)
    insert_shipment(
        masterdata_session,
        sales_order_id=order_id,
        line_id=line_id,
        allocation_id=allocation_id,
        product_id=product["id"],
        product_sku=product["sku"],
        warehouse_id=warehouse["id"],
        warehouse_code=warehouse["code"],
        quantity_shipped="80",
        dispatch_date=dispatch_day,
        dispatched_at=datetime(
            dispatch_day.year, dispatch_day.month, dispatch_day.day, 9, tzinfo=UTC
        ),
    )
    # An actual with no forecast (month +2) must be omitted from accuracy.
    order2_id, line2_id, allocation2_id = insert_sales_order(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="30",
        allocated_entered="30",
        allocation_stock="30",
    )
    assert allocation2_id is not None
    later_day = later + timedelta(days=3)
    insert_shipment(
        masterdata_session,
        sales_order_id=order2_id,
        line_id=line2_id,
        allocation_id=allocation2_id,
        product_id=product["id"],
        product_sku=product["sku"],
        warehouse_id=warehouse["id"],
        warehouse_code=warehouse["code"],
        quantity_shipped="30",
        dispatch_date=later_day,
        dispatched_at=datetime(later_day.year, later_day.month, later_day.day, 9, tzinfo=UTC),
    )

    response = admin_client.get(
        "/api/v1/planning/accuracy",
        params={
            "period_type": "MONTH",
            "period_from": current.isoformat(),
            "period_to": later.isoformat(),
            "product_id": product["id"],
            "warehouse_id": warehouse["id"],
        },
    )
    assert response.status_code == 200, response.text
    rows = response.json()
    assert [row["period_start"] for row in rows] == [
        current.isoformat(),
        following.isoformat(),
    ]
    assert rows[0]["product_code"] == "SKU-P2I02"
    assert rows[0]["warehouse_code"] == "WH-P2I02"
    assert dec(rows[0]["actual_quantity"]) == Decimal("80")
    assert dec(rows[0]["accuracy"]) == Decimal("0.75")
    assert dec(rows[1]["actual_quantity"]) == Decimal("0")
    assert rows[1]["accuracy"] is None


def test_P2I_04_manual_mode_uses_configured_reorder_point(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I04-M", code="WH-P2I04-M"
    )
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    assert get_policy(admin_client, link["id"])["rop_flags"] == ["ROP_MISSING"]

    saved = patch_policy_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"planning_method": "MANUAL", "reorder_point": "20", "safety_stock": "5"},
    )
    assert dec(saved["effective_reorder_point"]) == Decimal("20")
    assert saved["rop_flags"] == []
    assert saved["is_incomplete"] is False


def test_P2I_04_calculated_mode_uses_safety_plus_lead_time_demand(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I04-C", code="WH-P2I04-C"
    )
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    current = month_start()
    days = calendar.monthrange(current.year, current.month)[1]
    post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=current,
            quantity="100",
        ),
    )
    # A huge future-week forecast must not win over the current month.
    post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=monday_of() + timedelta(days=7),
            period_type="WEEK",
            quantity="9999",
        ),
    )
    saved = patch_policy_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"planning_method": "CALCULATED", "safety_stock": "5", "lead_time_days": 3},
    )
    # EA precision 0: 5 + (100/days)*3, rounded HALF_UP to a whole unit.
    expected = (Decimal("5") + (Decimal("100") / Decimal(days)) * Decimal("3")).quantize(
        Decimal("1")
    )
    assert dec(saved["effective_reorder_point"]) == expected
    assert saved["rop_flags"] == []

    # Precedence fallback: no current period, earliest future MONTH wins
    # over earliest future WEEK.
    product_b, warehouse_b = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I04-C2", code="WH-P2I04-C2"
    )
    link_b = link_product(admin_client, product_id=product_b["id"], warehouse_id=warehouse_b["id"])
    future_month = add_months(current, 2)
    future_days = calendar.monthrange(future_month.year, future_month.month)[1]
    post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product_b["id"],
            warehouse_id=warehouse_b["id"],
            period_start=monday_of() + timedelta(days=7),
            period_type="WEEK",
            quantity="700",
        ),
    )
    post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=product_b["id"],
            warehouse_id=warehouse_b["id"],
            period_start=future_month,
            quantity=str(future_days * 10),
        ),
    )
    saved_b = patch_policy_ok(
        admin_client,
        link_id=link_b["id"],
        version=link_b["version"],
        payload={"planning_method": "CALCULATED", "safety_stock": "0", "lead_time_days": 2},
    )
    assert dec(saved_b["effective_reorder_point"]) == Decimal("20")


def test_P2I_06_actual_lead_time_is_derived_from_receipts(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I06", code="WH-P2I06"
    )
    other_warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I06-X", code="WH-P2I06-X"
    )[1]
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    assert get_policy(admin_client, link["id"])["actual_lead_time_days"] is None

    receipt_day = date.today() - timedelta(days=5)
    insert_receipt(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        order_date=receipt_day - timedelta(days=20),
        receipt_date=receipt_day,
    )
    insert_receipt(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        order_date=receipt_day - timedelta(days=10),
        receipt_date=receipt_day,
    )
    # A receipt at another warehouse (99 days) must not move this mean.
    insert_receipt(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=other_warehouse["id"],
        location_id=location["id"],
        order_date=receipt_day - timedelta(days=99),
        receipt_date=receipt_day,
    )
    fetched = get_policy(admin_client, link["id"])
    assert dec(fetched["actual_lead_time_days"]) == Decimal("15")


def test_P2I_07_inventory_position_formula(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I07-F", code="WH-P2I07-F"
    )
    link = link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    set_balance(
        masterdata_session, product_id=product["id"], location_id=location["id"], on_hand="10"
    )
    insert_sales_order(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="10",
        allocated_entered="3",
        allocation_stock="3",
    )
    set_on_order(masterdata_session, link_id=link["id"], quantity="5")
    masterdata_session.expire_all()
    position = InventoryPositionService(masterdata_session).get(
        uuid.UUID(product["id"]), uuid.UUID(warehouse["id"])
    )
    assert position.link_id == uuid.UUID(link["id"])
    assert position.sellable_on_hand == Decimal("10")
    assert position.allocated == Decimal("3")
    assert position.available == Decimal("7")
    # Outstanding entered 10 - 3 allocated = 7 backordered (status 30).
    assert position.backordered == Decimal("7")
    assert position.committed == Decimal("10")
    assert position.on_order == Decimal("5")
    assert position.inventory_position == Decimal("12")


def test_P2I_07_inventory_position_includes_on_order(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    # Real PO flow (feature 09 fixtures): confirming adds on_order_qty.
    from app.tests.purchasing.test_purchase_orders import (
        command as po_command,
    )
    from app.tests.purchasing.test_purchase_orders import (
        line_payload,
        standard_po,
    )
    from app.tests.purchasing.test_purchase_orders import (
        world as po_world,
    )

    w = po_world(admin_client)
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="5", unit_cost="10.0000")],
    )
    confirmed = po_command(admin_client, order["id"], "confirm")
    assert confirmed.status_code == 200, confirmed.text

    masterdata_session.expire_all()
    position = InventoryPositionService(masterdata_session).get(
        uuid.UUID(w["product"]["id"]), uuid.UUID(w["warehouse"]["id"])
    )
    assert position.on_order == Decimal("5")
    assert position.inventory_position == Decimal("5")


def test_P2I_07_allocated_reduces_position(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I07-A", code="WH-P2I07-A"
    )
    link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    location = make_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    set_balance(
        masterdata_session, product_id=product["id"], location_id=location["id"], on_hand="20"
    )
    insert_sales_order(
        masterdata_session,
        product_id=product["id"],
        product_sku=product["sku"],
        uom_id=uom["id"],
        warehouse_id=warehouse["id"],
        location_id=location["id"],
        quantity="8",
        allocated_entered="8",
        allocation_stock="8",
    )
    masterdata_session.expire_all()
    position = InventoryPositionService(masterdata_session).get(
        uuid.UUID(product["id"]), uuid.UUID(warehouse["id"])
    )
    assert position.allocated == Decimal("8")
    assert position.available == Decimal("12")
    assert position.inventory_position == Decimal("12")
    assert position.backordered == Decimal("0")


def test_P2I_08_sellable_on_hand_excludes_virtual_locations(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I08", code="WH-P2I08"
    )
    link_product(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    standard = make_location(admin_client, warehouse_id=warehouse["id"], code="STD-01")
    damaged = make_location(
        admin_client, warehouse_id=warehouse["id"], code="DMG-01", location_type="DAMAGED"
    )
    qc = make_location(
        admin_client, warehouse_id=warehouse["id"], code="QC-01", location_type="QC_HOLD"
    )
    transit = make_location(
        admin_client, warehouse_id=warehouse["id"], code="TRN-01", location_type="IN_TRANSIT"
    )
    inactive = make_location(
        admin_client, warehouse_id=warehouse["id"], code="OFF-01", is_active=False
    )
    for location, qty in (
        (standard, "10"),
        (damaged, "100"),
        (qc, "50"),
        (transit, "30"),
        (inactive, "20"),
    ):
        set_balance(
            masterdata_session,
            product_id=product["id"],
            location_id=location["id"],
            on_hand=qty,
        )
    masterdata_session.expire_all()
    position = InventoryPositionService(masterdata_session).get(
        uuid.UUID(product["id"]), uuid.UUID(warehouse["id"])
    )
    assert position.sellable_on_hand == Decimal("10")
