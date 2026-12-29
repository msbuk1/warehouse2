"""Purchase order tests (feature 09: P2P-02..08, R2R-85/87, X-28, P2I-14).

Covers Planned incompleteness vs strict Entered saves, numbering, the full
command x status matrix (no 25, no approval gate at confirm), snapshots,
recomputed totals with discount and HALF_UP rounding, the VAT chain and
side rejection, charge snapshots/overrides, on-order maintenance through
confirm/cancel/edit/close-short, dimensions, ETag/idempotency, permissions,
list summary, CSV export and the attachments existence checker. Receipt
transitions (40/50), the normal 50 -> 90 close and the real P2P-05 invoice
test belong to features 10/11 and are deliberately not faked here.
"""

from __future__ import annotations

import re
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.domains.finance.dimensions.services import DimensionRegistry
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.warehouse.models import ProductWarehouse
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_payment_term,
    create_product,
    create_supplier,
    create_uom,
    create_warehouse,
    ensure_product_category,
    ensure_product_type,
    idempotency_headers,
)

PASSWORD = "po-test-password-123"


def dec(value: Any) -> Decimal:
    return Decimal(str(value))


def future(days: int = 7) -> str:
    return (date.today() + timedelta(days=days)).isoformat()


def past(days: int = 1) -> str:
    return (date.today() - timedelta(days=days)).isoformat()


# ---------------------------------------------------------------------------
# Fixture builders
# ---------------------------------------------------------------------------


def make_vat(
    client: TestClient,
    *,
    code: str = "PUR20",
    rate: str = "20.0000",
    applies_to: str = "PURCHASE",
    is_active: bool = True,
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": "standard",
            "applies_to": applies_to,
            "is_active": is_active,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    if rate is not None:
        rate_response = client.post(
            f"/api/v1/vat-codes/{vat_code['id']}/rates",
            json={"rate_pct": rate},
            headers=idempotency_headers(),
        )
        assert rate_response.status_code == 201, rate_response.text
    return vat_code


def make_product(
    client: TestClient,
    *,
    sku: str = "SKU-001",
    uom_id: str | None = None,
    type_code: str = "STANDARD",
    **overrides: Any,
) -> dict[str, Any]:
    if uom_id is None:
        existing = client.get("/api/v1/uoms", params={"filter": "code:EA"})
        rows = existing.json()["data"]
        uom_id = rows[0]["id"] if rows else create_uom(client)["id"]
    overrides.setdefault("type_id", ensure_product_type(client, code=type_code)["id"])
    return create_product(client, uom_id=uom_id, sku=sku, **overrides)


def make_supplier(client: TestClient, **overrides: Any) -> dict[str, Any]:
    return create_supplier(client, **overrides)


def link(client: TestClient, *, product_id: str, warehouse_id: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/product-warehouses",
        json={"product_id": product_id, "warehouse_id": warehouse_id},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def world(client: TestClient) -> dict[str, Any]:
    """Standard VAT/supplier/warehouse/product set, product linked."""
    vat = make_vat(client)
    supplier = make_supplier(client, vat_code_id=vat["id"])
    warehouse = create_warehouse(client)
    product = make_product(
        client,
        vat_code_id=vat["id"],
        gross_weight_kg="2.000",
        unit_volume_m3="0.500",
    )
    link(client, product_id=product["id"], warehouse_id=warehouse["id"])
    return {
        "vat": vat,
        "supplier": supplier,
        "warehouse": warehouse,
        "product": product,
    }


def line_payload(product_id: str, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "product_id": product_id,
        "quantity": "5",
        "unit_cost": "10.0000",
        "expected_date": future(),
    }
    payload.update(overrides)
    return payload


def create_po(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = client.post("/api/v1/purchase-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def standard_po(client: TestClient, w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"])],
    }
    payload.update(overrides)
    return create_po(client, payload)


def get_po(client: TestClient, po_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/purchase-orders/{po_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def patch_po(
    client: TestClient,
    po_id: str,
    payload: dict[str, Any],
    *,
    etag: str | None = None,
) -> Any:
    headers = idempotency_headers()
    if etag is not None:
        headers["If-Match"] = etag
    return client.patch(f"/api/v1/purchase-orders/{po_id}", json=payload, headers=headers)


def patch_ok(client: TestClient, po_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    current = get_po(client, po_id)
    response = patch_po(client, po_id, payload, etag=f'"{current["version"]}"')
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def command(
    client: TestClient, po_id: str, name: str, payload: dict[str, Any] | None = None
) -> Any:
    return client.post(
        f"/api/v1/purchase-orders/{po_id}/{name}",
        json=payload if payload is not None else {},
        headers=idempotency_headers(),
    )


def on_order(engine: Engine, product_id: str, warehouse_id: str) -> Decimal:
    with Session(engine) as session:
        link_row = session.execute(
            select(ProductWarehouse).where(
                ProductWarehouse.product_id == uuid.UUID(product_id),
                ProductWarehouse.warehouse_id == uuid.UUID(warehouse_id),
            )
        ).scalar_one_or_none()
        return dec(link_row.on_order_qty) if link_row is not None else Decimal("-1")


def set_status(engine: Engine, po_id: str, status: int) -> None:
    """Fixture helper: park an order at a fulfilment status directly."""
    with Session(engine) as session:
        order = session.get(PurchaseOrder, uuid.UUID(po_id))
        assert order is not None
        order.status = status
        session.commit()


def set_received(engine: Engine, po_id: str, quantity: str) -> None:
    with Session(engine) as session:
        order = session.get(PurchaseOrder, uuid.UUID(po_id))
        assert order is not None
        assert order.lines
        order.lines[0].quantity_received = Decimal(quantity)
        session.commit()


def make_charge_definition(
    client: TestClient,
    *,
    code: str = "FRT-001",
    basis: str = "FLAT",
    applies_per: str = "ORDER",
    rate: str = "5.0000",
    vat_code_id: str | None = None,
    side: str = "PURCHASE",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "side": side,
        "basis": basis,
        "applies_per": applies_per,
        "rate": rate,
        "account_role": "PURCHASE_EXPENSE" if side == "PURCHASE" else "SALES_REVENUE",
    }
    if vat_code_id is not None:
        payload["vat_code_id"] = vat_code_id
    response = client.post(
        "/api/v1/charge-definitions", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


# ---------------------------------------------------------------------------
# P2P-02 strict creation at 20; Planned 10 may be incomplete
# ---------------------------------------------------------------------------


def test_P2P_02_create_at_20_requires_active_supplier(admin_client: TestClient) -> None:
    w = world(admin_client)
    inactive = make_supplier(admin_client, code="SUP-OLD", is_active=False)
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": inactive["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "inactive" in response.json()["error"]["message"]


def test_P2P_02_create_at_20_requires_active_warehouse(admin_client: TestClient) -> None:
    w = world(admin_client)
    inactive_wh = create_warehouse(admin_client, code="WH-OLD", is_active=False)
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": inactive_wh["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_P2P_02_create_at_20_requires_lines(admin_client: TestClient) -> None:
    w = world(admin_client)
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_P2P_02_create_at_20_requires_positive_quantity(admin_client: TestClient) -> None:
    w = world(admin_client)
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"], quantity="0")],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_P2P_02_create_at_20_requires_expected_date(admin_client: TestClient) -> None:
    w = world(admin_client)
    # Neither the supplier nor the warehouse has a lead time to work a date out from.
    supplier = make_supplier(admin_client, code="SUP-NOLEAD", lead_time_days=None)
    product = make_product(admin_client, sku="SKU-NOLINK", vat_code_id=w["vat"]["id"])
    line = line_payload(product["id"])
    del line["expected_date"]
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": supplier["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "expected date" in response.json()["error"]["message"]


def test_P2P_02_quantity_precision_enforced_by_uom(admin_client: TestClient) -> None:
    w = world(admin_client)
    kg = create_uom(admin_client, code="KG", precision=3)
    product = make_product(admin_client, sku="SKU-KG", uom_id=kg["id"], vat_code_id=w["vat"]["id"])
    link(admin_client, product_id=product["id"], warehouse_id=w["warehouse"]["id"])
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(product["id"], quantity="1.0001")],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "decimal places" in response.json()["error"]["message"]


def test_P2P_02_inactive_product_rejected(admin_client: TestClient) -> None:
    w = world(admin_client)
    inactive = make_product(
        admin_client, sku="SKU-OFF", vat_code_id=w["vat"]["id"], is_active=False
    )
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(inactive["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "inactive" in response.json()["error"]["message"]


def test_P2P_02_unit_cost_required_and_non_negative(admin_client: TestClient) -> None:
    w = world(admin_client)
    missing = line_payload(w["product"]["id"])
    del missing["unit_cost"]
    payload = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [missing],
    }
    response = admin_client.post(
        "/api/v1/purchase-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 422

    negative = line_payload(w["product"]["id"], unit_cost="-1.0000")
    payload["lines"] = [negative]
    response = admin_client.post(
        "/api/v1/purchase-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 422


def test_P2P_02_planned_10_may_be_incomplete(admin_client: TestClient) -> None:
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={"initial_status": 10},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == 10
    assert body["supplier_id"] is None
    assert body["warehouse_id"] is None
    assert body["lines"] == []
    assert body["order_date"] == date.today().isoformat()
    assert dec(body["grand_total"]) == Decimal("0")


def test_P2P_02_planned_10_supplied_line_still_validated(admin_client: TestClient) -> None:
    vat = make_vat(admin_client)
    supplier = make_supplier(admin_client, vat_code_id=vat["id"])
    warehouse = create_warehouse(admin_client)
    product = make_product(admin_client, vat_code_id=vat["id"])

    # Expected date may be omitted at 10.
    line = line_payload(product["id"])
    del line["expected_date"]
    created = create_po(
        admin_client,
        {
            "initial_status": 10,
            "supplier_id": supplier["id"],
            "warehouse_id": warehouse["id"],
            "lines": [line],
        },
    )
    assert created["status"] == 10
    assert created["lines"][0]["expected_date"] is None

    # But a supplied line still needs resolvable VAT.
    bare_product = make_product(admin_client, sku="SKU-BARE")
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "initial_status": 10,
            "lines": [line_payload(bare_product["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    assert "VAT" in response.json()["error"]["message"]


# ---------------------------------------------------------------------------
# P2P-03 numbering
# ---------------------------------------------------------------------------


def test_P2P_03_po_number_format_and_never_reused(admin_client: TestClient) -> None:
    w = world(admin_client)
    first = standard_po(admin_client, w)
    assert re.fullmatch(r"PO-\d{8}-\d+", first["document_number"])
    cancelled = command(admin_client, first["id"], "cancel", {"reason": "Duplicate order."})
    assert cancelled.status_code == 200, cancelled.text
    second = standard_po(admin_client, w)
    assert second["document_number"] != first["document_number"]
    first_suffix = int(first["document_number"].rsplit("-", 1)[1])
    second_suffix = int(second["document_number"].rsplit("-", 1)[1])
    assert second_suffix > first_suffix


# ---------------------------------------------------------------------------
# P2P-04 status machine (no 25, no approval gate)
# ---------------------------------------------------------------------------


def test_P2P_04_status_transition_matrix(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)

    def at(status: int) -> dict[str, Any]:
        """A real order driven to the requested status (confirm is real at 30)."""
        if status == 10:
            return create_po(
                admin_client,
                {
                    "initial_status": 10,
                    "supplier_id": w["supplier"]["id"],
                    "warehouse_id": w["warehouse"]["id"],
                    "lines": [line_payload(w["product"]["id"])],
                },
            )
        order = standard_po(admin_client, w)
        if status == 20:
            return order
        confirmed = command(admin_client, order["id"], "confirm")
        assert confirmed.status_code == 200, confirmed.text
        if status == 30:
            confirmed_body: dict[str, Any] = confirmed.json()
            return confirmed_body
        if status in (40, 50):
            set_status(platform_engine, order["id"], status)
            return get_po(admin_client, order["id"])
        if status == 90:
            closed = command(
                admin_client, order["id"], "close-short", {"reason": "Supplier short."}
            )
            assert closed.status_code == 200, closed.text
            closed_body: dict[str, Any] = closed.json()
            return closed_body
        if status == 99:
            cancelled = command(
                admin_client, order["id"], "cancel", {"reason": "No longer needed."}
            )
            assert cancelled.status_code == 200, cancelled.text
            cancelled_body: dict[str, Any] = cancelled.json()
            return cancelled_body
        raise AssertionError(status)

    # enter: only from 10
    entered = command(admin_client, at(10)["id"], "enter")
    assert entered.status_code == 200 and entered.json()["status"] == 20
    for status in (20, 30, 40, 50, 90, 99):
        assert command(admin_client, at(status)["id"], "enter").status_code == 409, status

    # confirm: only from 20
    confirmed = command(admin_client, at(20)["id"], "confirm")
    assert confirmed.status_code == 200 and confirmed.json()["status"] == 30
    for status in (10, 30, 40, 50, 90, 99):
        assert command(admin_client, at(status)["id"], "confirm").status_code == 409, status

    # cancel: from 10/20/30 only
    for status in (10, 20, 30):
        result = command(admin_client, at(status)["id"], "cancel", {"reason": "Stop."})
        assert result.status_code == 200 and result.json()["status"] == 99, status
    for status in (40, 50, 90, 99):
        result = command(admin_client, at(status)["id"], "cancel", {"reason": "Stop."})
        assert result.status_code == 409, status

    # close-short (order): from 30/40 only
    for status in (30, 40):
        result = command(
            admin_client, at(status)["id"], "close-short", {"reason": "Short shipped."}
        )
        assert result.status_code == 200 and result.json()["status"] == 90, status
    for status in (10, 20, 50, 90, 99):
        result = command(
            admin_client, at(status)["id"], "close-short", {"reason": "Short shipped."}
        )
        assert result.status_code == 409, status

    # PATCH: 10/20/30 editable (30 stays 30), locked from 40 onward
    for status in (10, 20, 30):
        order = at(status)
        result = patch_ok(admin_client, order["id"], {"reference": "Edited."})
        assert result["status"] == status
    for status in (40, 50, 90, 99):
        order = at(status)
        result = patch_po(
            admin_client, order["id"], {"reference": "Edited."}, etag=f'"{order["version"]}"'
        )
        assert result.status_code == 409, status

    # No 25 anywhere.
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={"initial_status": 25},
        headers=idempotency_headers(),
    )
    assert response.status_code == 422
    response = admin_client.get("/api/v1/purchase-orders", params={"status": 25})
    assert response.status_code == 422


def test_P2P_04_confirmation_sets_30_and_records_actor(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    # Approval thresholds are seeded requiring approval (feature 03): confirm
    # in 09 must ignore them entirely, and the supplier needs no email.
    w = world(admin_client)
    assert w["supplier"].get("email") is None
    order = standard_po(admin_client, w)
    result = command(admin_client, order["id"], "confirm")
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["status"] == 30
    assert body["confirmed_by"] == "admin"
    assert body["confirmed_at"] is not None
    with Session(platform_engine) as session:
        stored = session.get(PurchaseOrder, uuid.UUID(order["id"]))
        assert stored is not None
        assert stored.confirmed_by_user_id is not None
        assert stored.created_by_user_id is not None


# ---------------------------------------------------------------------------
# P2P-06 Planned
# ---------------------------------------------------------------------------


def test_P2P_06_planned_incomplete_edit_enter_cancel(admin_client: TestClient) -> None:
    w = world(admin_client)
    planned = create_po(admin_client, {"initial_status": 10})

    # Enter is blocked while incomplete.
    assert command(admin_client, planned["id"], "enter").status_code == 422

    edited = patch_ok(
        admin_client,
        planned["id"],
        {
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    assert edited["status"] == 10
    entered = command(admin_client, planned["id"], "enter")
    assert entered.status_code == 200, entered.text
    assert entered.json()["status"] == 20

    other = create_po(admin_client, {"initial_status": 10})
    cancelled = command(admin_client, other["id"], "cancel", {"reason": "Changed mind."})
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == 99


def test_P2P_06_entered_po_can_return_to_planned_for_incomplete_work(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)

    # Strict saves at 20 refuse incomplete edits and point at Planned.
    response = patch_po(
        admin_client,
        order["id"],
        {"lines": []},
        etag=f'"{order["version"]}"',
    )
    assert response.status_code == 422
    assert "Planned (status 10)" in response.json()["error"]["message"]

    planned = command(admin_client, order["id"], "plan")
    assert planned.status_code == 200, planned.text
    assert planned.json()["status"] == 10

    # Incomplete PATCH now saves at 10: no lines, no supplier, no warehouse.
    emptied = patch_ok(
        admin_client,
        order["id"],
        {"lines": [], "supplier_id": None, "warehouse_id": None},
    )
    assert emptied["status"] == 10
    assert emptied["lines"] == []
    assert emptied["supplier_id"] is None
    assert dec(emptied["grand_total"]) == Decimal("0")

    # Re-enter requires completing the order again.
    assert command(admin_client, order["id"], "enter").status_code == 422
    patch_ok(
        admin_client,
        order["id"],
        {
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    entered = command(admin_client, order["id"], "enter")
    assert entered.status_code == 200, entered.text
    assert entered.json()["status"] == 20


def test_P2P_06_plan_rejected_from_other_statuses(admin_client: TestClient) -> None:
    w = world(admin_client)

    planned = create_po(admin_client, {"initial_status": 10})
    result = command(admin_client, planned["id"], "plan")
    assert result.status_code == 409
    assert "10 (Planned)" in result.json()["error"]["message"]

    confirmed_order = standard_po(admin_client, w)
    assert command(admin_client, confirmed_order["id"], "confirm").status_code == 200
    result = command(admin_client, confirmed_order["id"], "plan")
    assert result.status_code == 409
    assert "30 (Confirmed)" in result.json()["error"]["message"]


def test_P2P_06_plan_requires_edit_permission(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    _make_user(po_session, "viewerplan", ["purchasing:order:view"])

    sign_in(admin_client, platform_engine, "viewerplan", PASSWORD)
    result = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/plan",
        json={},
        headers=idempotency_headers(),
    )
    assert result.status_code == 403
    assert get_po(admin_client, order["id"])["status"] == 20


def test_P2P_06_plan_idempotent_replay_no_duplicate_audit_or_outbox(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    headers = idempotency_headers()
    first = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/plan", json={}, headers=headers
    )
    assert first.status_code == 200, first.text
    assert first.json()["status"] == 10

    second = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/plan", json={}, headers=headers
    )
    assert second.status_code == 200, second.text
    assert second.json()["version"] == first.json()["version"]

    with platform_engine.connect() as connection:
        audit_count = connection.execute(
            text(
                "SELECT count(*) FROM audit_event WHERE action = 'purchase_order.planned' "
                "AND entity_id = :po_id"
            ),
            {"po_id": order["id"]},
        ).scalar_one()
        outbox_count = connection.execute(
            text(
                "SELECT count(*) FROM outbox_message "
                "WHERE event_type = 'PurchaseOrderPlanned' AND aggregate_id = :po_id"
            ),
            {"po_id": order["id"]},
        ).scalar_one()
    assert audit_count == 1
    assert outbox_count == 1


# ---------------------------------------------------------------------------
# P2P-07 snapshots
# ---------------------------------------------------------------------------


def test_P2P_07_snapshots_survive_master_edits(admin_client: TestClient) -> None:
    w = world(admin_client)
    supplier = make_supplier(
        admin_client, code="SUP-SNAP", name="Snapshot Supplier", vat_code_id=w["vat"]["id"]
    )
    order = standard_po(admin_client, w, supplier_id=supplier["id"])
    original_description = w["product"]["description"]

    # Edit the product description, the supplier name and add a newer VAT rate.
    product_view = admin_client.get(f"/api/v1/products/{w['product']['id']}").json()
    response = admin_client.patch(
        f"/api/v1/products/{w['product']['id']}",
        json={"description": "Renamed product"},
        headers={**idempotency_headers(), "If-Match": f'"{product_view["version"]}"'},
    )
    assert response.status_code == 200, response.text
    supplier_view = admin_client.get(f"/api/v1/suppliers/{supplier['id']}").json()
    response = admin_client.patch(
        f"/api/v1/suppliers/{supplier['id']}",
        json={"name": "Renamed Supplier"},
        headers={**idempotency_headers(), "If-Match": f'"{supplier_view["version"]}"'},
    )
    assert response.status_code == 200, response.text
    rate_response = admin_client.post(
        f"/api/v1/vat-codes/{w['vat']['id']}/rates",
        json={"rate_pct": "25.0000", "valid_from": order["order_date"]},
        headers=idempotency_headers(),
    )
    assert rate_response.status_code == 201, rate_response.text

    fetched = get_po(admin_client, order["id"])
    assert fetched["lines"][0]["product_description"] == original_description
    assert fetched["supplier_name"] == "Snapshot Supplier"
    assert dec(fetched["lines"][0]["vat_rate_pct"]) == Decimal("20")


# ---------------------------------------------------------------------------
# P2P-08 totals
# ---------------------------------------------------------------------------


def test_P2P_08_totals_recomputed_client_totals_rejected(admin_client: TestClient) -> None:
    w = world(admin_client)
    # Client totals are forbidden on create and on PATCH.
    payload = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "grand_total": "999.99",
        "lines": [line_payload(w["product"]["id"])],
    }
    response = admin_client.post(
        "/api/v1/purchase-orders", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 422

    order = create_po(
        admin_client,
        {
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [
                line_payload(w["product"]["id"], quantity="2", discount_percent="10"),
                line_payload(w["product"]["id"], quantity="1", unit_cost="2.3450"),
            ],
        },
    )
    # 2 x 10.00 x 0.9 = 18.00; 1 x 2.345 -> 2.35 (HALF_UP on .005).
    # VAT 20% per rounded line: 3.60 + 0.47.
    assert dec(order["line_net_total"]) == Decimal("20.35")
    assert dec(order["line_vat_total"]) == Decimal("4.07")
    assert dec(order["charge_net_total"]) == Decimal("0")
    assert dec(order["grand_total"]) == Decimal("24.42")

    response = patch_po(
        admin_client,
        order["id"],
        {"line_net_total": "1.00"},
        etag=f'"{order["version"]}"',
    )
    assert response.status_code == 422


# ---------------------------------------------------------------------------
# R2R-85 / R2R-87 VAT chain
# ---------------------------------------------------------------------------


def test_R2R_85_vat_chain_explicit_product_supplier(admin_client: TestClient) -> None:
    w = world(admin_client)
    zero = make_vat(admin_client, code="PUR0", rate="0.0000")
    supplier_zero = make_supplier(admin_client, code="SUP-Z0", vat_code_id=zero["id"])

    # Explicit code beats the product default.
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], vat_code_id=zero["id"])],
    )
    assert order["lines"][0]["vat_code_id"] == zero["id"]
    assert dec(order["lines"][0]["vat_rate_pct"]) == Decimal("0")

    # Product default (20%) beats the supplier default (0%).
    order = standard_po(admin_client, w, supplier_id=supplier_zero["id"])
    assert order["lines"][0]["vat_code_id"] == w["vat"]["id"]
    assert dec(order["lines"][0]["vat_rate_pct"]) == Decimal("20")

    # Supplier default applies when the product has none.
    bare = make_product(admin_client, sku="SKU-NOVAT")
    order = standard_po(admin_client, w, lines=[line_payload(bare["id"])])
    assert order["lines"][0]["vat_code_id"] == w["vat"]["id"]
    assert dec(order["lines"][0]["vat_rate_pct"]) == Decimal("20")


def test_R2R_87_vat_side_rejected_explicit_and_product_default(admin_client: TestClient) -> None:
    w = world(admin_client)
    sales_vat = make_vat(admin_client, code="SAL20", applies_to="SALES")

    # Explicit SALES code on a purchase line.
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"], vat_code_id=sales_vat["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422

    # Product default SALES code rejects even though the supplier has a valid
    # PURCHASE code — no fall-through (R2R-87).
    bad_product = make_product(admin_client, sku="SKU-BADV", vat_code_id=sales_vat["id"])
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(bad_product["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422

    # Inactive product default likewise rejects (no fall-through).
    inactive_vat = make_vat(admin_client, code="PURIN", is_active=False)
    inactive_product = make_product(admin_client, sku="SKU-INACV", vat_code_id=inactive_vat["id"])
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(inactive_product["id"])],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


# ---------------------------------------------------------------------------
# X-28 charges
# ---------------------------------------------------------------------------


def test_X_28_po_flat_charge(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, vat_code_id=w["vat"]["id"])
    order = standard_po(admin_client, w, charges=[{"charge_definition_id": definition["id"]}])
    charge = order["charges"][0]
    assert charge["basis"] == "FLAT"
    assert dec(charge["amount"]) == Decimal("5")
    assert dec(charge["effective_amount"]) == Decimal("5")
    assert dec(charge["vat_amount"]) == Decimal("1.00")
    assert dec(order["charge_net_total"]) == Decimal("5")
    assert dec(order["charge_vat_total"]) == Decimal("1.00")
    # Line: 5 x 10.00 = 50.00 + VAT 10.00; grand = 50 + 10 + 5 + 1.
    assert dec(order["grand_total"]) == Decimal("66.00")


def test_X_28_po_weight_and_volume_charge(admin_client: TestClient) -> None:
    w = world(admin_client)
    weight_def = make_charge_definition(admin_client, code="WGT-001", basis="WEIGHT", rate="1.5000")
    volume_def = make_charge_definition(
        admin_client, code="VOL-001", basis="VOLUME", rate="10.0000"
    )
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="3")],
        charges=[
            {"charge_definition_id": weight_def["id"]},
            {"charge_definition_id": volume_def["id"]},
        ],
    )
    by_code = {c["definition_code"]: c for c in order["charges"]}
    # 3 units x 2.000 kg = 6 kg basis at 1.50; 3 x 0.500 m3 = 1.5 at 10.00.
    assert dec(by_code["WGT-001"]["basis_quantity"]) == Decimal("6.0000")
    assert dec(by_code["WGT-001"]["amount"]) == Decimal("9.00")
    assert dec(by_code["VOL-001"]["basis_quantity"]) == Decimal("1.5000")
    assert dec(by_code["VOL-001"]["amount"]) == Decimal("15.00")


def test_X_28_receipt_applies_estimate(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(
        admin_client, code="RCPT-001", basis="WEIGHT", applies_per="RECEIPT", rate="1.0000"
    )
    order = standard_po(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="4")],
        charges=[{"charge_definition_id": definition["id"]}],
    )
    charge = order["charges"][0]
    assert charge["applies_per"] == "RECEIPT"
    # Estimated at the ordered quantity on the PO (recalculated at receipt).
    assert dec(charge["basis_quantity"]) == Decimal("8.0000")
    assert dec(charge["amount"]) == Decimal("8.00")


def test_X_28_duplicate_definition_rejected(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client)
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
            "charges": [
                {"charge_definition_id": definition["id"]},
                {"charge_definition_id": definition["id"]},
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_X_28_charge_override_requires_reason_and_locks_recalc(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, vat_code_id=w["vat"]["id"])
    other_def = make_charge_definition(admin_client, code="FRT-002", rate="2.0000")

    # Override without a reason is rejected.
    response = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
            "charges": [
                {
                    "charge_definition_id": definition["id"],
                    "override_amount": "7.5000",
                    "is_overridden": True,
                }
            ],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422

    order = standard_po(
        admin_client,
        w,
        charges=[
            {
                "charge_definition_id": definition["id"],
                "override_amount": "7.5000",
                "override_reason": "Agreed freight capped.",
                "is_overridden": True,
            },
            {"charge_definition_id": other_def["id"]},
        ],
    )
    charges = {c["definition_code"]: c for c in order["charges"]}
    assert charges["FRT-001"]["is_overridden"]
    assert dec(charges["FRT-001"]["effective_amount"]) == Decimal("7.5000")

    # Quantity edit: the overridden charge stays locked, the flat 2.00 charge
    # is unaffected by quantity (flat basis), so edit via a weight definition
    # instead to prove recalculation on a non-overridden charge.
    weight_def = make_charge_definition(admin_client, code="WGT-OVR", basis="WEIGHT", rate="1.0000")
    order2 = standard_po(
        admin_client,
        w,
        lines=[line_payload(w["product"]["id"], quantity="2")],
        charges=[{"charge_definition_id": weight_def["id"]}],
    )
    assert dec(order2["charges"][0]["amount"]) == Decimal("4.00")
    line = order2["lines"][0]
    patched = patch_ok(
        admin_client,
        order2["id"],
        {
            "lines": [
                {
                    "id": line["id"],
                    "product_id": line["product_id"],
                    "quantity": "5",
                    "unit_cost": line["unit_cost"],
                    "expected_date": line["expected_date"],
                }
            ]
        },
    )
    assert dec(patched["charges"][0]["amount"]) == Decimal("10.00")

    # The overridden charge on the first order keeps its amount after a PATCH
    # that omits charges (recalculate non-overridden only).
    first_line = order["lines"][0]
    patched = patch_ok(
        admin_client,
        order["id"],
        {
            "lines": [
                {
                    "id": first_line["id"],
                    "product_id": first_line["product_id"],
                    "quantity": "9",
                    "unit_cost": first_line["unit_cost"],
                    "expected_date": first_line["expected_date"],
                }
            ]
        },
    )
    kept = {c["definition_code"]: c for c in patched["charges"]}
    assert dec(kept["FRT-001"]["effective_amount"]) == Decimal("7.5000")


# ---------------------------------------------------------------------------
# P2I-14 on-order
# ---------------------------------------------------------------------------


def test_P2I_14_on_order_confirm_adds_and_aggregates_duplicates(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="3"),
            line_payload(w["product"]["id"], quantity="2"),
        ],
    )
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")
    result = command(admin_client, order["id"], "confirm")
    assert result.status_code == 200, result.text
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("5")


def test_P2I_14_missing_link_row_blocks_confirm_422(admin_client: TestClient) -> None:
    w = world(admin_client)
    unlinked = make_product(admin_client, sku="SKU-UNL", vat_code_id=w["vat"]["id"])
    order = standard_po(admin_client, w, lines=[line_payload(unlinked["id"])])
    result = command(admin_client, order["id"], "confirm")
    assert result.status_code == 422
    message = result.json()["error"]["message"]
    assert "SKU-UNL" in message
    assert w["warehouse"]["code"] in message


def test_P2I_14_cancel_from_30_subtracts(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    assert command(admin_client, order["id"], "confirm").status_code == 200
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("5")
    result = command(admin_client, order["id"], "cancel", {"reason": "Supplier failed."})
    assert result.status_code == 200, result.text
    assert result.json()["status"] == 99
    assert result.json()["cancel_reason"] == "Supplier failed."
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")


def test_P2I_14_cancel_from_20_is_noop(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    result = command(admin_client, order["id"], "cancel", {"reason": "Not needed."})
    assert result.status_code == 200
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")


def test_P2I_14_edit_confirmed_adjusts_on_order_incl_warehouse_change(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    warehouse2 = create_warehouse(admin_client, code="WH-2")
    link(admin_client, product_id=w["product"]["id"], warehouse_id=warehouse2["id"])
    order = standard_po(admin_client, w)
    assert command(admin_client, order["id"], "confirm").status_code == 200
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("5")

    # Warehouse move on the confirmed order shifts on-order wholesale.
    moved = patch_ok(admin_client, order["id"], {"warehouse_id": warehouse2["id"]})
    assert moved["status"] == 30
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")
    assert on_order(platform_engine, w["product"]["id"], warehouse2["id"]) == Decimal("5")

    # Quantity edit applies the delta at the new warehouse.
    line = moved["lines"][0]
    edited = patch_ok(
        admin_client,
        order["id"],
        {
            "lines": [
                {
                    "id": line["id"],
                    "product_id": line["product_id"],
                    "quantity": "8",
                    "unit_cost": line["unit_cost"],
                    "expected_date": line["expected_date"],
                }
            ]
        },
    )
    assert edited["status"] == 30
    assert on_order(platform_engine, w["product"]["id"], warehouse2["id"]) == Decimal("8")

    # Editing towards a warehouse the product is not linked to is rejected.
    warehouse3 = create_warehouse(admin_client, code="WH-3")
    result = patch_po(
        admin_client,
        order["id"],
        {"warehouse_id": warehouse3["id"]},
        etag=f'"{edited["version"]}"',
    )
    assert result.status_code == 422
    assert on_order(platform_engine, w["product"]["id"], warehouse2["id"]) == Decimal("8")


def test_P2I_14_service_lines_excluded(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    service_product = make_product(
        admin_client, sku="SVC-001", type_code="SERVICE", vat_code_id=w["vat"]["id"]
    )
    # Deliberately no product_warehouse link for the service product.
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="2"),
            line_payload(service_product["id"], quantity="7"),
        ],
    )
    result = command(admin_client, order["id"], "confirm")
    assert result.status_code == 200, result.text
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("2")


def test_P2I_14_confirm_replay_exactly_once(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    headers = idempotency_headers()
    first = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/confirm", json={}, headers=headers
    )
    assert first.status_code == 200, first.text
    second = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/confirm", json={}, headers=headers
    )
    assert second.status_code == 200, second.text
    assert second.json()["id"] == order["id"]
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("5")
    with platform_engine.connect() as connection:
        count = connection.execute(
            text(
                "SELECT count(*) FROM outbox_message WHERE event_type = 'PurchaseOrderConfirmed' "
                "AND aggregate_id = :po_id"
            ),
            {"po_id": order["id"]},
        ).scalar_one()
    assert count == 1


def test_P2I_14_on_order_not_writable_via_warehouse_api(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    product2 = make_product(admin_client, sku="SKU-NOW", vat_code_id=w["vat"]["id"])
    response = admin_client.post(
        "/api/v1/product-warehouses",
        json={
            "product_id": product2["id"],
            "warehouse_id": w["warehouse"]["id"],
            "on_order_qty": "99",
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    assert "on_order_qty" not in response.json()
    assert on_order(platform_engine, product2["id"], w["warehouse"]["id"]) == Decimal("0")


# ---------------------------------------------------------------------------
# Cancel guards + close-short
# ---------------------------------------------------------------------------


def test_cancel_requires_reason(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    for bad in ("", "   "):
        result = command(admin_client, order["id"], "cancel", {"reason": bad})
        assert result.status_code == 422
    assert get_po(admin_client, order["id"])["status"] == 20


def test_cancel_blocked_when_received(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    assert command(admin_client, order["id"], "confirm").status_code == 200
    set_received(platform_engine, order["id"], "1")
    result = command(admin_client, order["id"], "cancel", {"reason": "Too late."})
    assert result.status_code == 422


def test_close_short_line_whole_remainder_and_auto_close_90(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    product2 = make_product(admin_client, sku="SKU-002", vat_code_id=w["vat"]["id"])
    link(admin_client, product_id=product2["id"], warehouse_id=w["warehouse"]["id"])
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(product2["id"], quantity="4"),
        ],
    )
    assert command(admin_client, order["id"], "confirm").status_code == 200
    first, second = order["lines"]

    result = command(
        admin_client,
        order["id"],
        f"lines/{first['id']}/close-short",
        {"reason": "Supplier cannot fulfil."},
    )
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["status"] == 30
    closed_line = body["lines"][0]
    assert dec(closed_line["quantity_closed"]) == Decimal("5")
    assert closed_line["closed_by"] == "admin"
    assert closed_line["close_reason"] == "Supplier cannot fulfil."
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")
    assert on_order(platform_engine, product2["id"], w["warehouse"]["id"]) == Decimal("4")

    result = command(
        admin_client,
        order["id"],
        f"lines/{second['id']}/close-short",
        {"reason": "Also short."},
    )
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["status"] == 90
    assert body["closed_by"] == "admin"
    assert on_order(platform_engine, product2["id"], w["warehouse"]["id"]) == Decimal("0")


def test_close_short_order_closes_all(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["product"]["id"], quantity="3"),
        ],
    )
    assert command(admin_client, order["id"], "confirm").status_code == 200
    result = command(admin_client, order["id"], "close-short", {"reason": "Cancelled by supplier."})
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["status"] == 90
    assert all(dec(line["quantity_closed"]) > 0 for line in body["lines"])
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")


def test_close_short_from_40_fixture(admin_client: TestClient, platform_engine: Engine) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    assert command(admin_client, order["id"], "confirm").status_code == 200
    set_status(platform_engine, order["id"], 40)
    result = command(admin_client, order["id"], "close-short", {"reason": "Balance short."})
    assert result.status_code == 200, result.text
    assert result.json()["status"] == 90
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == Decimal("0")


def test_close_short_reason_required_and_open_guard(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["product"]["id"], quantity="3"),
        ],
    )
    # At 20 close-short is a conflict.
    assert (
        command(admin_client, order["id"], "close-short", {"reason": "Early."}).status_code == 409
    )
    assert command(admin_client, order["id"], "confirm").status_code == 200
    first = order["lines"][0]
    # Blank reason rejected.
    result = command(
        admin_client, order["id"], f"lines/{first['id']}/close-short", {"reason": "  "}
    )
    assert result.status_code == 422
    # Close once, then again: nothing open left on that line.
    result = command(
        admin_client, order["id"], f"lines/{first['id']}/close-short", {"reason": "Short."}
    )
    assert result.status_code == 200, result.text
    result = command(
        admin_client, order["id"], f"lines/{first['id']}/close-short", {"reason": "Again."}
    )
    assert result.status_code == 422


def test_close_short_line_frozen_against_patch(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_po(
        admin_client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["product"]["id"], quantity="3"),
        ],
    )
    assert command(admin_client, order["id"], "confirm").status_code == 200
    first, second = order["lines"]
    result = command(
        admin_client, order["id"], f"lines/{first['id']}/close-short", {"reason": "Short."}
    )
    assert result.status_code == 200, result.text
    current = result.json()

    def line_echo(line: dict[str, Any], **changes: Any) -> dict[str, Any]:
        payload = {
            "id": line["id"],
            "product_id": line["product_id"],
            "quantity": line["quantity"],
            "unit_cost": line["unit_cost"],
            "expected_date": line["expected_date"],
        }
        payload.update(changes)
        return payload

    # Changing the closed line is a conflict.
    response = patch_po(
        admin_client,
        order["id"],
        {"lines": [line_echo(current["lines"][0], quantity="4"), line_echo(second)]},
        etag=f'"{current["version"]}"',
    )
    assert response.status_code == 409
    # Omitting the closed line is a conflict.
    response = patch_po(
        admin_client,
        order["id"],
        {"lines": [line_echo(second)]},
        etag=f'"{current["version"]}"',
    )
    assert response.status_code == 409
    # Editing the open line while echoing the closed one unchanged works.
    patched = patch_ok(
        admin_client,
        order["id"],
        {"lines": [line_echo(current["lines"][0]), line_echo(second, quantity="6")]},
    )
    assert patched["status"] == 30
    assert dec(patched["lines"][0]["quantity_closed"]) == Decimal("5")


# ---------------------------------------------------------------------------
# Dimensions
# ---------------------------------------------------------------------------


def _dimension_setup(po_session: Session) -> tuple[Any, dict[str, Any]]:
    registry = DimensionRegistry(po_session)
    dimension = registry.create(actor="system", code="DEPT", name="Department", required_for="NONE")
    values: dict[str, Any] = {}
    for code in ("VAL-P", "VAL-C", "VAL-S", "VAL-W", "VAL-X"):
        values[code] = registry.create_value(
            actor="system", dimension_id=dimension.id, code=code, name=code
        )
    po_session.commit()
    return dimension, values


def test_dimensions_chain_default(admin_client: TestClient, po_session: Session) -> None:
    dimension, values = _dimension_setup(po_session)
    registry = DimensionRegistry(po_session)
    w = world(admin_client)
    category = ensure_product_category(admin_client)

    product_p = make_product(admin_client, sku="DIM-P", vat_code_id=w["vat"]["id"])
    product_c = make_product(admin_client, sku="DIM-C", vat_code_id=w["vat"]["id"])

    registry.put_defaults(
        actor="system",
        owner_type="product",
        owner_id=uuid.UUID(product_p["id"]),
        defaults=[(dimension.id, values["VAL-P"].id)],
    )
    registry.put_defaults(
        actor="system",
        owner_type="product_category",
        owner_id=uuid.UUID(category["id"]),
        defaults=[(dimension.id, values["VAL-C"].id)],
    )
    registry.put_defaults(
        actor="system",
        owner_type="supplier",
        owner_id=uuid.UUID(w["supplier"]["id"]),
        defaults=[(dimension.id, values["VAL-S"].id)],
    )
    registry.put_defaults(
        actor="system",
        owner_type="warehouse",
        owner_id=uuid.UUID(w["warehouse"]["id"]),
        defaults=[(dimension.id, values["VAL-W"].id)],
    )
    po_session.commit()

    def dim_value(order: dict[str, Any]) -> str:
        entries = order["lines"][0]["dimensions"] or []
        mapping: dict[str, str] = {e["dimension_id"]: e["value_id"] for e in entries}
        value: str = mapping[str(dimension.id)]
        return value

    # Product's own default wins.
    order = standard_po(admin_client, w, lines=[line_payload(product_p["id"])])
    assert dim_value(order) == str(values["VAL-P"].id)
    # Category default is inherited when the product has none of its own.
    order = standard_po(admin_client, w, lines=[line_payload(product_c["id"])])
    assert dim_value(order) == str(values["VAL-C"].id)
    # NOTE: products C/W share the GEN category (helpers ensure it), so to
    # isolate supplier/warehouse tiers use products in a bare category.
    bare_category = admin_client.post(
        "/api/v1/product-categories",
        json={"code": "BARE", "name": "Bare"},
        headers=idempotency_headers(),
    )
    assert bare_category.status_code == 201, bare_category.text
    bare_id = bare_category.json()["id"]
    product_s2 = make_product(
        admin_client, sku="DIM-S2", vat_code_id=w["vat"]["id"], category_id=bare_id
    )
    product_w2 = make_product(
        admin_client, sku="DIM-W2", vat_code_id=w["vat"]["id"], category_id=bare_id
    )
    order = standard_po(admin_client, w, lines=[line_payload(product_s2["id"])])
    assert dim_value(order) == str(values["VAL-S"].id)
    order = standard_po(
        admin_client,
        w,
        supplier_id=make_supplier(admin_client, code="SUP-NODIM")["id"],
        lines=[line_payload(product_w2["id"])],
    )
    assert dim_value(order) == str(values["VAL-W"].id)


def test_dimensions_explicit_override_permission_and_no_reason(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    dimension, values = _dimension_setup(po_session)
    registry = DimensionRegistry(po_session)
    w = world(admin_client)
    registry.put_defaults(
        actor="system",
        owner_type="product",
        owner_id=uuid.UUID(w["product"]["id"]),
        defaults=[(dimension.id, values["VAL-P"].id)],
    )
    po_session.commit()

    explicit = [{"dimension_id": str(dimension.id), "value_id": str(values["VAL-X"].id)}]
    same_as_default = [{"dimension_id": str(dimension.id), "value_id": str(values["VAL-P"].id)}]

    # Admin holds accounting:dimension:override (administrator bundle) and no
    # reason field exists on the line — creation succeeds.
    order = standard_po(
        admin_client, w, lines=[line_payload(w["product"]["id"], dimensions=explicit)]
    )
    stored = order["lines"][0]["dimensions"]
    assert {e["dimension_id"]: e["value_id"] for e in stored}[str(dimension.id)] == str(
        values["VAL-X"].id
    )

    # A user without the override scope is refused the deviation (403) but may
    # echo the resolved default explicitly.
    create_user(
        po_session,
        login="buyer",
        password=PASSWORD,
        permission_codes=[
            "purchasing:order:view",
            "purchasing:order:create",
            "purchasing:order:edit",
            "purchasing:order:confirm",
            "catalog:product:view",
            "catalog:uom:view",
            "warehouse:warehouse:view",
            "partners:supplier:view",
            "accounting:vat:view",
        ],
    )
    buyer = admin_client  # reuse the client cookie jar, re-signed below
    sign_in(buyer, platform_engine, "buyer", PASSWORD)
    payload = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [line_payload(w["product"]["id"], dimensions=explicit)],
    }
    response = buyer.post("/api/v1/purchase-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 403, response.text
    payload["lines"] = [line_payload(w["product"]["id"], dimensions=same_as_default)]
    response = buyer.post("/api/v1/purchase-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text

    # An invalid explicit value (value of another dimension) is a 422.
    sign_in(buyer, platform_engine, "admin", "admin-password-123")
    bogus = [{"dimension_id": str(dimension.id), "value_id": str(uuid.uuid4())}]
    response = buyer.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"], dimensions=bogus)],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


# ---------------------------------------------------------------------------
# ETag / idempotency
# ---------------------------------------------------------------------------


def test_patch_if_match_missing_and_stale_409(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)

    detail = admin_client.get(f"/api/v1/purchase-orders/{order['id']}")
    assert detail.headers.get("etag") == f'"{order["version"]}"'

    # Missing If-Match -> 409 (no silent overwrite).
    response = patch_po(admin_client, order["id"], {"reference": "No etag."})
    assert response.status_code == 409
    # Stale If-Match -> 409.
    response = patch_po(admin_client, order["id"], {"reference": "Stale."}, etag='"999"')
    assert response.status_code == 409
    # Correct If-Match -> 200 and the version moves.
    patched = patch_ok(admin_client, order["id"], {"reference": "Fresh."})
    assert patched["reference"] == "Fresh."
    assert patched["version"] == order["version"] + 1


def test_create_idempotency_replay(admin_client: TestClient) -> None:
    w = world(admin_client)
    payload = {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "reference": "IDEMP-1",
        "lines": [line_payload(w["product"]["id"])],
    }
    headers = idempotency_headers()
    first = admin_client.post("/api/v1/purchase-orders", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    second = admin_client.post("/api/v1/purchase-orders", json=payload, headers=headers)
    assert second.status_code == 201, second.text
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["document_number"] == first.json()["document_number"]
    listing = admin_client.get("/api/v1/purchase-orders", params={"search": "IDEMP-1"}).json()
    assert listing["pagination"]["total"] == 1


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------


def _make_user(po_session: Session, login: str, perms: list[str]) -> None:
    create_user(po_session, login=login, password=PASSWORD, permission_codes=perms)


def test_permissions_view_and_export_scopes(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    _make_user(po_session, "viewer09", ["purchasing:order:view"])
    _make_user(po_session, "noperm09", ["dashboard:view"])

    client = admin_client
    sign_in(client, platform_engine, "viewer09", PASSWORD)
    assert client.get("/api/v1/purchase-orders").status_code == 200
    assert client.get(f"/api/v1/purchase-orders/{order['id']}").status_code == 200
    exported = client.post("/api/v1/purchase-orders/export", json={})
    assert exported.status_code == 200, exported.text
    # Writes are denied.
    assert (
        client.post(
            "/api/v1/purchase-orders",
            json={
                "supplier_id": w["supplier"]["id"],
                "warehouse_id": w["warehouse"]["id"],
                "lines": [line_payload(w["product"]["id"])],
            },
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert (
        client.patch(
            f"/api/v1/purchase-orders/{order['id']}",
            json={"reference": "Nope."},
            headers={**idempotency_headers(), "If-Match": f'"{order["version"]}"'},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/purchase-orders/{order['id']}/confirm",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/purchase-orders/{order['id']}/cancel",
            json={"reason": "Nope."},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/purchase-orders/{order['id']}/close-short",
            json={"reason": "Nope."},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )

    sign_in(client, platform_engine, "noperm09", PASSWORD)
    assert client.get("/api/v1/purchase-orders").status_code == 403
    assert client.post("/api/v1/purchase-orders/export", json={}).status_code == 403


def test_permissions_command_scopes(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    base_reads = [
        "purchasing:order:view",
        "catalog:product:view",
        "catalog:uom:view",
        "warehouse:warehouse:view",
        "partners:supplier:view",
        "accounting:vat:view",
    ]
    _make_user(po_session, "creator09", [*base_reads, "purchasing:order:create"])
    _make_user(po_session, "editor09", [*base_reads, "purchasing:order:edit"])
    _make_user(po_session, "confirmer09", [*base_reads, "purchasing:order:confirm"])
    _make_user(po_session, "canceller09", [*base_reads, "purchasing:order:cancel"])
    _make_user(po_session, "closer09", [*base_reads, "purchasing:order:close"])

    # Creator can create but not edit/confirm.
    sign_in(admin_client, platform_engine, "creator09", PASSWORD)
    created = admin_client.post(
        "/api/v1/purchase-orders",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "lines": [line_payload(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    created_id = created.json()["id"]
    assert (
        admin_client.patch(
            f"/api/v1/purchase-orders/{created_id}",
            json={"reference": "Nope."},
            headers={**idempotency_headers(), "If-Match": '"1"'},
        ).status_code
        == 403
    )
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/confirm",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )

    # Editor can edit and enter, but confirm/cancel/close are denied.
    sign_in(admin_client, platform_engine, "editor09", PASSWORD)
    planned = admin_client.post(
        "/api/v1/purchase-orders",
        json={"initial_status": 10},
        headers=idempotency_headers(),
    )
    assert planned.status_code == 403  # edit scope does not include create
    current = admin_client.get(f"/api/v1/purchase-orders/{created_id}").json()
    patched = admin_client.patch(
        f"/api/v1/purchase-orders/{created_id}",
        json={"reference": "Edited by editor."},
        headers={
            **idempotency_headers(),
            "If-Match": f'"{current["version"]}"',
        },
    )
    assert patched.status_code == 200, patched.text
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/confirm",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/cancel",
            json={"reason": "Nope."},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/close-short",
            json={"reason": "Nope."},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )

    # Confirmer confirms, but cannot cancel.
    sign_in(admin_client, platform_engine, "confirmer09", PASSWORD)
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/confirm",
            json={},
            headers=idempotency_headers(),
        ).status_code
        == 200
    )
    assert (
        admin_client.post(
            f"/api/v1/purchase-orders/{created_id}/cancel",
            json={"reason": "Nope."},
            headers=idempotency_headers(),
        ).status_code
        == 403
    )

    # Canceller cancels.
    sign_in(admin_client, platform_engine, "canceller09", PASSWORD)
    cancelled = admin_client.post(
        f"/api/v1/purchase-orders/{created_id}/cancel",
        json={"reason": "Cancelled by canceller."},
        headers=idempotency_headers(),
    )
    assert cancelled.status_code == 200, cancelled.text

    # Closer closes short a fresh confirmed order.
    sign_in(admin_client, platform_engine, "admin", "admin-password-123")
    fresh = standard_po(admin_client, w)
    assert command(admin_client, fresh["id"], "confirm").status_code == 200
    sign_in(admin_client, platform_engine, "closer09", PASSWORD)
    closed = admin_client.post(
        f"/api/v1/purchase-orders/{fresh['id']}/close-short",
        json={"reason": "Closed by closer."},
        headers=idempotency_headers(),
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == 90


# ---------------------------------------------------------------------------
# List filters, summary, export
# ---------------------------------------------------------------------------


def test_list_filters_and_summary_values(admin_client: TestClient) -> None:
    w = world(admin_client)
    warehouse2 = create_warehouse(admin_client, code="WH-2")
    link(admin_client, product_id=w["product"]["id"], warehouse_id=warehouse2["id"])

    order_a = standard_po(
        admin_client, w, reference="SUM-A", lines=[line_payload(w["product"]["id"])]
    )
    order_b = standard_po(
        admin_client,
        w,
        warehouse_id=warehouse2["id"],
        reference="SUM-B",
        lines=[line_payload(w["product"]["id"], expected_date=past())],
    )
    standard_po(admin_client, w, reference="SUM-C")  # stays Entered (not open)
    assert command(admin_client, order_a["id"], "confirm").status_code == 200
    assert command(admin_client, order_b["id"], "confirm").status_code == 200

    listing = admin_client.get("/api/v1/purchase-orders").json()
    summary = listing["summary"]
    assert summary["open_po_count"] == 2
    assert summary["open_warehouse_count"] == 2
    # Each PO: 5 x 10.00 = 50.00 + VAT 10.00 = 60.00.
    assert dec(summary["value_on_order"]) == Decimal("120.00")
    assert summary["late_count"] == 1
    assert dec(summary["received_this_month_total"]) == Decimal("0")
    assert summary["received_this_month_count"] == 0

    # List rows carry received_pct 0 before any receipt exists.
    row_a = next(r for r in listing["data"] if r["id"] == order_a["id"])
    assert dec(row_a["received_pct"]) == Decimal("0")

    # Filters narrow the page but not the summary.
    filtered = admin_client.get("/api/v1/purchase-orders", params={"status": 30}).json()
    assert filtered["pagination"]["total"] == 2
    assert filtered["summary"]["open_po_count"] == 2
    searched = admin_client.get("/api/v1/purchase-orders", params={"search": "SUM-A"}).json()
    assert searched["pagination"]["total"] == 1
    by_supplier = admin_client.get(
        "/api/v1/purchase-orders",
        params={"supplier_id": w["supplier"]["id"]},
    ).json()
    assert by_supplier["pagination"]["total"] == 3
    by_filter_term = admin_client.get(
        "/api/v1/purchase-orders", params={"filter": "status:20"}
    ).json()
    assert by_filter_term["pagination"]["total"] == 1


def test_export_csv_content_and_ids(admin_client: TestClient) -> None:
    w = world(admin_client)
    order_a = standard_po(admin_client, w, reference="EXP-A")
    order_b = standard_po(admin_client, w, reference="EXP-B")

    response = admin_client.post("/api/v1/purchase-orders/export", json={})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert 'filename="purchase-orders.csv"' in response.headers["content-disposition"]
    lines = response.text.strip().splitlines()
    assert lines[0].startswith("PO number,Supplier code,Supplier name")
    assert order_a["document_number"] in response.text
    assert order_b["document_number"] in response.text
    # Grand total column renders the server-computed 60.00.
    assert ",60.0000," in response.text or ",60.00," in response.text or ",60," in response.text

    # Explicit ids restrict the export; unknown ids are ignored.
    response = admin_client.post("/api/v1/purchase-orders/export", json={"ids": [order_a["id"]]})
    assert order_a["document_number"] in response.text
    assert order_b["document_number"] not in response.text
    response = admin_client.post(
        "/api/v1/purchase-orders/export", json={"ids": [str(uuid.uuid4())]}
    )
    assert order_a["document_number"] not in response.text
    assert response.text.strip().splitlines()[0].startswith("PO number")


# ---------------------------------------------------------------------------
# Attachments registry + payment term defaulting
# ---------------------------------------------------------------------------


def test_attachments_upload_to_missing_po_is_404(
    admin_client: TestClient, app: Any, tmp_path: Any
) -> None:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    missing = admin_client.post(
        "/api/v1/attachments",
        files={"file": ("note.pdf", b"%PDF-1.4 attachment body", "application/pdf")},
        data={
            "record_type": "purchase_order",
            "record_id": str(uuid.uuid4()),
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert missing.status_code == 404, missing.text

    w = world(admin_client)
    order = standard_po(admin_client, w)
    stored = admin_client.post(
        "/api/v1/attachments",
        files={"file": ("note.pdf", b"%PDF-1.4 attachment body", "application/pdf")},
        data={"record_type": "purchase_order", "record_id": order["id"]},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert stored.status_code == 201, stored.text
    assert stored.json()["record_id"] == order["id"]


def test_attachments_purchase_order_existence_checker(
    admin_client: TestClient, po_session: Session
) -> None:
    from app.domains.platform.attachments.registry import RECORD_TYPES

    definition = RECORD_TYPES["purchase_order"]
    assert definition.existence_checker is not None
    w = world(admin_client)
    order = standard_po(admin_client, w)
    assert definition.existence_checker(po_session, order["id"]) is True
    assert definition.existence_checker(po_session, str(uuid.uuid4())) is False
    assert definition.existence_checker(po_session, "not-a-uuid") is False


def test_payment_term_defaults_from_supplier_and_blank_allowed(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    term = create_payment_term(admin_client, code="NET60", name="Net 60", days=60)
    with_term = make_supplier(
        admin_client, code="SUP-TERM", vat_code_id=w["vat"]["id"], payment_term_id=term["id"]
    )
    order = standard_po(admin_client, w, supplier_id=with_term["id"])
    assert order["payment_term_id"] == term["id"]
    assert order["payment_term_code"] == "NET60"

    # Explicit blank wins over the supplier default.
    blanked = create_po(
        admin_client,
        {
            "supplier_id": with_term["id"],
            "warehouse_id": w["warehouse"]["id"],
            "payment_term_id": None,
            "lines": [line_payload(w["product"]["id"])],
        },
    )
    assert blanked["payment_term_id"] is None

    # A supplier without terms does not block creation.
    bare_supplier = make_supplier(admin_client, code="SUP-BARE", vat_code_id=w["vat"]["id"])
    order = standard_po(admin_client, w, supplier_id=bare_supplier["id"])
    assert order["payment_term_id"] is None


# ---------------------------------------------------------------------------
# Copy order (new Planned draft from any source status)
# ---------------------------------------------------------------------------


def test_purchase_order_copy_from_partly_received_creates_planned_draft(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, vat_code_id=w["vat"]["id"])
    order = standard_po(
        admin_client,
        w,
        reference="COPY-09",
        lines=[
            line_payload(
                w["product"]["id"],
                quantity="5",
                unit_cost="10.0000",
                discount_percent="10",
                expected_date=future(3),
            )
        ],
        charges=[{"charge_definition_id": definition["id"]}],
    )
    assert command(admin_client, order["id"], "confirm").status_code == 200
    set_received(platform_engine, order["id"], "2")
    set_status(platform_engine, order["id"], 40)
    source = get_po(admin_client, order["id"])
    on_order_before = on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"])

    response = command(admin_client, order["id"], "copy")
    assert response.status_code == 201, response.text
    copied = response.json()
    assert copied["id"] != source["id"]
    assert copied["document_number"] != source["document_number"]
    assert copied["status"] == 10
    assert copied["status_label"] == "Planned"
    assert copied["order_date"] == date.today().isoformat()
    assert copied["supplier_id"] == source["supplier_id"]
    assert copied["warehouse_id"] == source["warehouse_id"]
    assert copied["payment_term_id"] == source["payment_term_id"]
    assert copied["reference"] == "COPY-09"
    assert copied["created_by"] == "admin"
    assert copied["confirmed_by"] is None
    assert copied["confirmed_at"] is None
    assert dec(copied["received_pct"]) == Decimal("0")

    source_line = source["lines"][0]
    copied_line = copied["lines"][0]
    assert copied_line["id"] != source_line["id"]
    assert copied_line["product_id"] == source_line["product_id"]
    assert dec(copied_line["quantity"]) == dec(source_line["quantity"]) == Decimal("5")
    assert dec(copied_line["unit_cost"]) == dec(source_line["unit_cost"])
    assert dec(copied_line["discount_percent"]) == dec(source_line["discount_percent"])
    assert copied_line["expected_date"] == source_line["expected_date"] == future(3)
    assert copied_line["vat_code_id"] == source_line["vat_code_id"]
    assert dec(copied_line["quantity_received"]) == Decimal("0")
    assert dec(copied_line["quantity_invoiced"]) == Decimal("0")
    assert dec(copied_line["quantity_closed"]) == Decimal("0")

    assert len(copied["charges"]) == 1
    assert copied["charges"][0]["id"] != source["charges"][0]["id"]
    assert copied["charges"][0]["charge_definition_id"] == definition["id"]
    assert dec(copied["charges"][0]["amount"]) == dec(source["charges"][0]["amount"])

    totals = (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    )
    for total in totals:
        assert dec(copied[total]) == dec(source[total])

    # Copying does not move on-order quantities; the source is untouched.
    assert on_order(platform_engine, w["product"]["id"], w["warehouse"]["id"]) == on_order_before
    after = get_po(admin_client, order["id"])
    assert after["status"] == 40
    assert after["version"] == source["version"]
    assert dec(after["lines"][0]["quantity_received"]) == Decimal("2")

    assert command(admin_client, str(uuid.uuid4()), "copy").status_code == 404


def test_purchase_order_copy_from_cancelled_and_received_orders(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    w = world(admin_client)
    cancelled = standard_po(admin_client, w, reference="COPY-CXL")
    assert (
        command(admin_client, cancelled["id"], "cancel", {"reason": "Withdrawn."}).status_code
        == 200
    )
    copied = command(admin_client, cancelled["id"], "copy")
    assert copied.status_code == 201, copied.text
    body = copied.json()
    assert body["status"] == 10
    assert body["cancelled_by"] is None
    assert dec(body["lines"][0]["quantity"]) == Decimal("5")
    assert dec(body["lines"][0]["quantity_received"]) == Decimal("0")
    assert get_po(admin_client, cancelled["id"])["status"] == 99

    received = standard_po(admin_client, w, reference="COPY-RCV")
    assert command(admin_client, received["id"], "confirm").status_code == 200
    set_received(platform_engine, received["id"], "5")
    set_status(platform_engine, received["id"], 50)
    copied_received = command(admin_client, received["id"], "copy")
    assert copied_received.status_code == 201, copied_received.text
    received_body = copied_received.json()
    assert received_body["status"] == 10
    assert dec(received_body["lines"][0]["quantity"]) == Decimal("5")
    assert dec(received_body["lines"][0]["quantity_received"]) == Decimal("0")
    source_after = get_po(admin_client, received["id"])
    assert source_after["status"] == 50
    assert dec(source_after["lines"][0]["quantity_received"]) == Decimal("5")


def test_purchase_order_copy_requires_create_permission(
    admin_client: TestClient, po_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w)
    _make_user(po_session, "viewer-copy09", ["purchasing:order:view"])
    _make_user(
        po_session,
        "creator-copy09",
        ["purchasing:order:view", "purchasing:order:create"],
    )

    sign_in(admin_client, platform_engine, "viewer-copy09", PASSWORD)
    assert command(admin_client, order["id"], "copy").status_code == 403

    sign_in(admin_client, platform_engine, "creator-copy09", PASSWORD)
    copied = command(admin_client, order["id"], "copy")
    assert copied.status_code == 201, copied.text
    assert copied.json()["created_by"] == "creator-copy09"
    assert copied.json()["status"] == 10


def test_purchase_order_copy_idempotency_replay(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_po(admin_client, w, reference="COPY-IDEMP-09")
    headers = idempotency_headers()
    first = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/copy", json={}, headers=headers
    )
    assert first.status_code == 201, first.text
    second = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/copy", json={}, headers=headers
    )
    assert second.status_code == 201, second.text
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["document_number"] == first.json()["document_number"]
    listing = admin_client.get("/api/v1/purchase-orders", params={"search": "COPY-IDEMP-09"}).json()
    assert listing["pagination"]["total"] == 2


def test_po_line_open_quantity_floored_at_zero_on_over_receipt(
    admin_client: TestClient, platform_engine: Engine
) -> None:
    from app.domains.reporting.operational import OperationalReportService

    w = world(admin_client)
    order = standard_po(admin_client, w, lines=[line_payload(w["product"]["id"], quantity="5")])
    assert command(admin_client, order["id"], "confirm").status_code == 200
    # Over-receipt (received beyond ordered) via the fixture helper.
    set_received(platform_engine, order["id"], "7")

    with Session(platform_engine) as session:
        stored = session.get(PurchaseOrder, uuid.UUID(order["id"]))
        assert stored is not None and stored.lines
        assert dec(stored.lines[0].quantity_received) == Decimal("7")
        assert stored.lines[0].open_quantity == Decimal("0")

        result = OperationalReportService(session).purchase_order_status(
            supplier_id=uuid.UUID(w["supplier"]["id"])
        )
        row = next(entry for entry in result.rows if str(entry.purchase_order_id) == order["id"])
        assert dec(row.open_quantity_total) == Decimal("0")
