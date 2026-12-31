"""Shared builders for the planning (feature 18) tests."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.inventory.stock.models import InventoryBalance
from app.domains.purchasing.orders.models import PurchaseOrder, PurchaseOrderLine
from app.domains.purchasing.receiving.models import GoodsReceipt, GoodsReceiptLine
from app.domains.sales.fulfilment.models import (
    SalesOrderAllocation,
    Shipment,
    ShipmentLine,
)
from app.domains.sales.orders.models import SalesOrder, SalesOrderLine
from app.domains.warehouse.models import ProductWarehouse
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    ensure_product_type,
    idempotency_headers,
)


def dec(value: Any) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def month_start(day: date | None = None) -> date:
    today = day or date.today()
    return date(today.year, today.month, 1)


def add_months(start: date, months: int) -> date:
    month_index = start.month - 1 + months
    return date(start.year + month_index // 12, month_index % 12 + 1, 1)


def monday_of(day: date | None = None) -> date:
    today = day or date.today()
    return today - timedelta(days=today.weekday())


def make_product_warehouse(
    client: TestClient,
    *,
    uom_id: str,
    sku: str,
    code: str,
    lead_time_days: int = 3,
    uom_code: str = "EA",
) -> tuple[dict[str, Any], dict[str, Any]]:
    product = create_product(
        client,
        uom_id=uom_id,
        sku=sku,
        lead_time_days=lead_time_days,
        type_code=ensure_product_type(client, code="STANDARD")["code"],
    )
    warehouse = create_warehouse(client, code=code)
    _ = uom_code
    return product, warehouse


def ea_uom(client: TestClient) -> dict[str, Any]:
    return create_uom(client)


def kg_uom(client: TestClient) -> dict[str, Any]:
    return create_uom(client, code="KG", precision=3)


def link_product(client: TestClient, *, product_id: str, warehouse_id: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/product-warehouses",
        json={"product_id": product_id, "warehouse_id": warehouse_id},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def patch_policy_response(
    client: TestClient, *, link_id: str, version: int, payload: dict[str, Any]
) -> Any:
    return client.patch(
        f"/api/v1/planning/policies/{link_id}",
        json=payload,
        headers={**idempotency_headers(), "If-Match": f'"{version}"'},
    )


def patch_policy_ok(
    client: TestClient, *, link_id: str, version: int, payload: dict[str, Any]
) -> dict[str, Any]:
    response = patch_policy_response(client, link_id=link_id, version=version, payload=payload)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def get_policy(client: TestClient, link_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/planning/policies/{link_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def post_forecast_response(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post("/api/v1/planning/forecasts", json=payload, headers=idempotency_headers())


def post_forecast_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_forecast_response(client, payload)
    assert response.status_code in (200, 201), response.text
    body: dict[str, Any] = response.json()
    return body


def forecast_payload(
    *,
    product_id: str,
    warehouse_id: str,
    period_start: date,
    quantity: str = "10",
    period_type: str = "MONTH",
    confidence: int | None = None,
    source: str = "MANUAL",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "product_id": product_id,
        "warehouse_id": warehouse_id,
        "period_type": period_type,
        "period_start": period_start.isoformat(),
        "quantity": quantity,
        "source": source,
    }
    if confidence is not None:
        payload["confidence"] = confidence
    return payload


def make_location(
    client: TestClient, *, warehouse_id: str, code: str, **overrides: Any
) -> dict[str, Any]:
    return create_location(client, warehouse_id=warehouse_id, code=code, **overrides)


def set_balance(
    session: Session,
    *,
    product_id: str,
    location_id: str,
    on_hand: str,
    allocated: str = "0",
) -> InventoryBalance:
    balance = session.execute(
        select(InventoryBalance).where(
            InventoryBalance.product_id == uuid.UUID(product_id),
            InventoryBalance.location_id == uuid.UUID(location_id),
        )
    ).scalar_one_or_none()
    if balance is None:
        balance = InventoryBalance(
            product_id=uuid.UUID(product_id),
            location_id=uuid.UUID(location_id),
            on_hand=Decimal(on_hand),
            allocated=Decimal(allocated),
            version=1,
            created_by="system",
            updated_by="system",
        )
        session.add(balance)
    else:
        balance.on_hand = Decimal(on_hand)
        balance.allocated = Decimal(allocated)
        balance.version += 1
        balance.updated_by = "system"
    session.commit()
    session.expire_all()
    return balance


def set_on_order(session: Session, *, link_id: str, quantity: str) -> None:
    link = session.get(ProductWarehouse, uuid.UUID(link_id))
    assert link is not None
    link.on_order_qty = Decimal(quantity)
    session.commit()
    session.expire_all()


def insert_sales_order(
    session: Session,
    *,
    product_id: str,
    product_sku: str,
    uom_id: str,
    warehouse_id: str,
    location_id: str,
    quantity: str = "10",
    allocated_entered: str = "0",
    fulfilled: str = "0",
    closed: str = "0",
    conversion: str = "1",
    status: int = 30,
    allocation_stock: str | None = None,
    allocation_state: str = "ACTIVE",
    line_warehouse_id: str | None = None,
    product_type_code: str = "STANDARD",
    uom_code: str = "EA",
) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID | None]:
    """Direct SO(+line+allocation) fixture rows for position/accuracy tests."""

    order = SalesOrder(
        document_type="SALES_ORDER",
        document_number=f"SO-{uuid.uuid4().hex[:12].upper()}",
        status=status,
        order_date=date.today(),
        warehouse_id=uuid.UUID(warehouse_id),
        created_by="system",
        updated_by="system",
    )
    session.add(order)
    session.flush()
    line = SalesOrderLine(
        sales_order_id=order.id,
        line_number=1,
        product_id=uuid.UUID(product_id),
        product_sku=product_sku,
        product_description=f"Product {product_sku}",
        product_type_code=product_type_code,
        uom_id=uuid.UUID(uom_id),
        uom_code=uom_code,
        stock_uom_id=uuid.UUID(uom_id),
        stock_uom_code=uom_code,
        sales_uom_conversion=Decimal(conversion),
        warehouse_id=uuid.UUID(line_warehouse_id) if line_warehouse_id else None,
        quantity=Decimal(quantity),
        unit_price=Decimal("0"),
        quantity_allocated=Decimal(allocated_entered),
        quantity_fulfilled=Decimal(fulfilled),
        quantity_closed=Decimal(closed),
    )
    session.add(line)
    session.flush()
    allocation_id: uuid.UUID | None = None
    if allocation_stock is not None:
        allocation = SalesOrderAllocation(
            sales_order_id=order.id,
            sales_order_line_id=line.id,
            product_id=uuid.UUID(product_id),
            warehouse_id=uuid.UUID(line_warehouse_id or warehouse_id),
            location_id=uuid.UUID(location_id),
            quantity=Decimal(allocation_stock),
            state=allocation_state,
            created_by="system",
        )
        session.add(allocation)
        session.flush()
        allocation_id = allocation.id
    session.commit()
    session.expire_all()
    return order.id, line.id, allocation_id


def insert_shipment(
    session: Session,
    *,
    sales_order_id: uuid.UUID,
    line_id: uuid.UUID,
    allocation_id: uuid.UUID,
    product_id: str,
    product_sku: str,
    warehouse_id: str,
    warehouse_code: str,
    quantity_shipped: str,
    dispatch_date: date | None = None,
    dispatched_at: datetime | None = None,
    status: str = "DISPATCHED",
) -> uuid.UUID:
    shipment = Shipment(
        document_type="SHIPMENT",
        document_number=f"SHP-{uuid.uuid4().hex[:12].upper()}",
        status=status,
        version=1,
        sales_order_id=sales_order_id,
        warehouse_id=uuid.UUID(warehouse_id),
        warehouse_code=warehouse_code,
        dispatch_date=dispatch_date,
        dispatched_at=dispatched_at or datetime.now(UTC),
        dispatched_by="system",
        created_by="system",
        updated_by="system",
    )
    session.add(shipment)
    session.flush()
    session.add(
        ShipmentLine(
            shipment_id=shipment.id,
            line_number=1,
            sales_order_id=sales_order_id,
            sales_order_line_id=line_id,
            sales_order_allocation_id=allocation_id,
            product_id=uuid.UUID(product_id),
            product_sku=product_sku,
            product_type_code="STANDARD",
            quantity_allocated=Decimal(quantity_shipped),
            quantity_picked=Decimal(quantity_shipped),
            quantity_shipped=Decimal(quantity_shipped),
        )
    )
    session.commit()
    session.expire_all()
    return shipment.id


def insert_receipt(
    session: Session,
    *,
    product_id: str,
    product_sku: str,
    uom_id: str,
    warehouse_id: str,
    location_id: str,
    order_date: date,
    receipt_date: date,
    quantity: str = "5",
    uom_code: str = "EA",
) -> uuid.UUID:
    """Direct PO + PO line + posted GRN + line rows (actual-lead-time fixture)."""

    order = PurchaseOrder(
        document_type="PURCHASE_ORDER",
        document_number=f"PO-{uuid.uuid4().hex[:12].upper()}",
        status=50,
        order_date=order_date,
        warehouse_id=uuid.UUID(warehouse_id),
        created_by="system",
        updated_by="system",
    )
    session.add(order)
    session.flush()
    po_line = PurchaseOrderLine(
        purchase_order_id=order.id,
        line_number=1,
        product_id=uuid.UUID(product_id),
        product_sku=product_sku,
        product_description=f"Product {product_sku}",
        product_type_code="STANDARD",
        uom_id=uuid.UUID(uom_id),
        uom_code=uom_code,
        quantity=Decimal(quantity),
        unit_cost=Decimal("1.0000"),
        quantity_received=Decimal(quantity),
    )
    session.add(po_line)
    session.flush()
    receipt = GoodsReceipt(
        document_type="GOODS_RECEIPT",
        document_number=f"GRN-{uuid.uuid4().hex[:12].upper()}",
        status=30,
        version=1,
        purchase_order_id=order.id,
        warehouse_id=uuid.UUID(warehouse_id),
        receipt_date=receipt_date,
        created_by="system",
        updated_by="system",
    )
    session.add(receipt)
    session.flush()
    session.add(
        GoodsReceiptLine(
            goods_receipt_id=receipt.id,
            line_number=1,
            purchase_order_line_id=po_line.id,
            product_id=uuid.UUID(product_id),
            product_sku=product_sku,
            product_description=f"Product {product_sku}",
            product_type_code="STANDARD",
            uom_id=uuid.UUID(uom_id),
            uom_code=uom_code,
            quantity=Decimal(quantity),
            unit_cost=Decimal("1.0000"),
            ordered_quantity=Decimal(quantity),
            quantity_received_before=Decimal("0"),
            quantity_received_after=Decimal(quantity),
            is_stock_line=True,
            location_id=uuid.UUID(location_id),
        )
    )
    session.commit()
    session.expire_all()
    return receipt.id


def generate_suggestions(
    client: TestClient, payload: dict[str, Any] | None = None
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/planning/suggestions/generate",
        json=payload or {},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def list_suggestions(
    client: TestClient, params: dict[str, Any] | None = None
) -> list[dict[str, Any]]:
    response = client.get("/api/v1/planning/suggestions", params=params or {})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    rows: list[dict[str, Any]] = body["data"]
    return rows


def review_suggestion_response(client: TestClient, *, suggestion_id: str, version: int) -> Any:
    return client.post(
        f"/api/v1/planning/suggestions/{suggestion_id}/review",
        json={},
        headers={**idempotency_headers(), "If-Match": f'"{version}"'},
    )
