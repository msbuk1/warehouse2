"""Fulfilment method slice 1 tests (feature 47: FFM-01, FFM-02, FFM-09, FFM-10, FFM-13).

Covers the settings object, seeded Standard behaviour, customer/company
inheritance, order snapshot immutability, method change audit and locking,
delete/deactivate rules and the required-field validation shared by every
sales-order write path (API create/update, import engine handler, and the
service used by future quotation conversion).
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.partners.models import Customer
from app.domains.platform.imports.batch_service import ImportBatchService
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.models import AuditEvent
from app.domains.sales.fulfilment_methods.models import (
    MANUAL_FULFILMENT_METHOD_ID,
    SERVICE_FULFILMENT_METHOD_ID,
    STANDARD_FULFILMENT_METHOD_ID,
)
from app.domains.sales.orders.models import SalesOrder
from app.domains.sales.orders.services import LineInput, SalesOrderService
from app.tests.masterdata_helpers import (
    create_customer,
    create_payment_term,
    create_product,
    create_uom,
    create_warehouse,
    ensure_product_type,
    idempotency_headers,
)


def _make_vat(client: TestClient) -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": "SAL20",
            "name": "VAT SAL20",
            "category": "standard",
            "applies_to": "SALES",
            "is_active": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat_code: dict[str, Any] = response.json()
    rate = client.post(
        f"/api/v1/vat-codes/{vat_code['id']}/rates",
        json={"rate_pct": "20.0000"},
        headers=idempotency_headers(),
    )
    assert rate.status_code == 201, rate.text
    return vat_code


def _world(client: TestClient, **customer_overrides: Any) -> dict[str, Any]:
    vat = _make_vat(client)
    term = create_payment_term(client)
    fields: dict[str, Any] = {
        "vat_code_id": vat["id"],
        "payment_term_id": term["id"],
        "credit_limit": "100000.0000",
        "address_line1": "1 High Street",
        "city": "Townsworth",
        "postcode": "AB1 2CD",
        "country_code": "GB",
    }
    fields.update(customer_overrides)
    customer = create_customer(client, **fields)
    warehouse = create_warehouse(client)
    uom = create_uom(client)
    ensure_product_type(client, code="STOCK")
    product = create_product(
        client,
        uom_id=uom["id"],
        sku="SKU-001",
        vat_code_id=vat["id"],
        retail_price="10.0000",
        gross_weight_kg="2.000",
        unit_volume_m3="0.500",
        type_code=ensure_product_type(client, code="STOCK")["code"],
    )
    return {
        "vat": vat,
        "term": term,
        "customer": customer,
        "warehouse": warehouse,
        "product": product,
    }


def _line(product_id: str) -> dict[str, Any]:
    return {"product_id": product_id, "quantity": "5"}


def _create_order(client: TestClient, w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "customer_id": w["customer"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": [_line(w["product"]["id"])],
    }
    payload.update(overrides)
    response = client.post("/api/v1/sales-orders", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _get_order(client: TestClient, order_id: str) -> dict[str, Any]:
    response = client.get(f"/api/v1/sales-orders/{order_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch_order(client: TestClient, order_id: str, payload: dict[str, Any]) -> Any:
    current = _get_order(client, order_id)
    headers = idempotency_headers()
    headers["If-Match"] = f'"{current["version"]}"'
    return client.patch(f"/api/v1/sales-orders/{order_id}", json=payload, headers=headers)


def _methods(client: TestClient) -> dict[str, dict[str, Any]]:
    response = client.get("/api/v1/fulfilment-methods", params={"page_size": 100})
    assert response.status_code == 200, response.text
    return {row["code"]: row for row in response.json()["data"]}


def _create_method(
    client: TestClient, *, code: str = "EXPRESS", **overrides: Any
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "code": code,
        "name": f"Method {code}",
        "allocation_mode": "AUTOMATIC",
        "ship_complete": False,
        "non_stock_invoicing": "WITH_GOODS",
        "invoice_timing": "ON_DESPATCH",
    }
    payload.update(overrides)
    response = client.post(
        "/api/v1/fulfilment-methods", json=payload, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch_method(client: TestClient, method_id: str, payload: dict[str, Any]) -> Any:
    current = client.get(f"/api/v1/fulfilment-methods/{method_id}")
    headers = idempotency_headers()
    headers["If-Match"] = current.headers["ETag"]
    return client.patch(f"/api/v1/fulfilment-methods/{method_id}", json=payload, headers=headers)


def _audit_actions(session: Session) -> list[str]:
    session.expire_all()
    return [
        row.action
        for row in session.execute(select(AuditEvent).order_by(AuditEvent.occurred_at)).scalars()
    ]


# ---------------------------------------------------------------------------
# FFM-01 / FFM-02
# ---------------------------------------------------------------------------


def test_FFM_01_order_inherits_customer_method_or_company_default_and_snapshots_settings(
    admin_client: TestClient, so_session: Session
) -> None:
    w = _world(admin_client)
    custom = _create_method(
        admin_client,
        code="EXPRESS",
        allocation_mode="MANUAL",
        ship_complete=True,
        non_stock_invoicing="STRAIGHT_TO_INVOICE",
        invoice_timing="ON_ACKNOWLEDGEMENT",
        default_warehouse_id=w["warehouse"]["id"],
    )
    patched_customer = admin_client.patch(
        f"/api/v1/customers/{w['customer']['id']}",
        json={"fulfilment_method_id": custom["id"]},
        headers={
            **idempotency_headers(),
            "If-Match": f'"{w["customer"]["version"]}"',
        },
    )
    assert patched_customer.status_code == 200, patched_customer.text

    order = _create_order(admin_client, w)
    assert order["fulfilment_method_id"] == custom["id"]
    assert order["fulfilment_method_code"] == "EXPRESS"
    assert order["fulfilment_method_name"] == "Method EXPRESS"
    assert order["fulfilment_allocation_mode"] == "MANUAL"
    assert order["fulfilment_ship_complete"] is True
    assert order["fulfilment_non_stock_invoicing"] == "STRAIGHT_TO_INVOICE"
    assert order["fulfilment_invoice_timing"] == "ON_ACKNOWLEDGEMENT"
    assert order["fulfilment_default_warehouse_id"] == w["warehouse"]["id"]

    # Customer with no method falls back to the company default (Standard).
    other_customer = create_customer(admin_client, code="CUS-NONE")
    other = _create_order(admin_client, w, customer_id=other_customer["id"])
    assert other["fulfilment_method_id"] == str(STANDARD_FULFILMENT_METHOD_ID)
    assert other["fulfilment_method_code"] == "STANDARD"
    assert other["fulfilment_allocation_mode"] == "AUTOMATIC"
    assert other["fulfilment_ship_complete"] is False
    assert other["fulfilment_non_stock_invoicing"] == "WITH_GOODS"
    assert other["fulfilment_invoice_timing"] == "ON_DESPATCH"

    # Editing the method later never changes an order already entered...
    updated = _patch_method(
        admin_client,
        custom["id"],
        {
            "name": "Express v2",
            "allocation_mode": "AUTOMATIC",
            "ship_complete": False,
            "non_stock_invoicing": "WITH_GOODS",
            "invoice_timing": "ON_DESPATCH",
        },
    )
    assert updated.status_code == 200, updated.text
    still = _get_order(admin_client, order["id"])
    assert still["fulfilment_method_id"] == custom["id"]
    assert still["fulfilment_method_name"] == "Method EXPRESS"
    assert still["fulfilment_allocation_mode"] == "MANUAL"
    assert still["fulfilment_ship_complete"] is True
    assert still["fulfilment_invoice_timing"] == "ON_ACKNOWLEDGEMENT"

    # ...while a new order picks up the method's current settings.
    fresh = _create_order(admin_client, w)
    assert fresh["fulfilment_method_id"] == custom["id"]
    assert fresh["fulfilment_method_name"] == "Express v2"
    assert fresh["fulfilment_allocation_mode"] == "AUTOMATIC"
    assert fresh["fulfilment_invoice_timing"] == "ON_DESPATCH"

    # Customer snapshot keeps the reference on the customer record.
    stored = so_session.get(Customer, uuid.UUID(w["customer"]["id"]))
    assert stored is not None
    assert str(stored.fulfilment_method_id) == custom["id"]


def test_FFM_02_seeded_standard_reproduces_pre_feature_behaviour(
    admin_client: TestClient,
) -> None:
    seeded = _methods(admin_client)
    assert set(seeded) >= {"STANDARD", "SERVICE", "MANUAL"}
    standard = seeded["STANDARD"]
    assert standard["name"] == "Standard"
    assert standard["allocation_mode"] == "AUTOMATIC"
    assert standard["ship_complete"] is False
    assert standard["non_stock_invoicing"] == "WITH_GOODS"
    assert standard["invoice_timing"] == "ON_DESPATCH"
    assert standard["despatch_method_id"] is None
    assert standard["default_warehouse_id"] is None

    assert seeded["SERVICE"]["name"] == "Service"
    assert seeded["SERVICE"]["allocation_mode"] == "AUTOMATIC"
    assert seeded["SERVICE"]["ship_complete"] is False
    assert seeded["SERVICE"]["non_stock_invoicing"] == "STRAIGHT_TO_INVOICE"
    assert seeded["SERVICE"]["invoice_timing"] == "ON_ACKNOWLEDGEMENT"

    assert seeded["MANUAL"]["name"] == "Manual allocation"
    assert seeded["MANUAL"]["allocation_mode"] == "MANUAL"
    assert seeded["MANUAL"]["ship_complete"] is False
    assert seeded["MANUAL"]["non_stock_invoicing"] == "WITH_GOODS"
    assert seeded["MANUAL"]["invoice_timing"] == "ON_DESPATCH"
    assert standard["id"] == str(STANDARD_FULFILMENT_METHOD_ID)
    assert seeded["SERVICE"]["id"] == str(SERVICE_FULFILMENT_METHOD_ID)
    assert seeded["MANUAL"]["id"] == str(MANUAL_FULFILMENT_METHOD_ID)

    w = _world(admin_client)
    order = _create_order(admin_client, w)
    assert order["fulfilment_method_code"] == "STANDARD"
    assert order["fulfilment_allocation_mode"] == "AUTOMATIC"
    assert order["fulfilment_ship_complete"] is False
    assert order["fulfilment_non_stock_invoicing"] == "WITH_GOODS"
    assert order["fulfilment_invoice_timing"] == "ON_DESPATCH"


# ---------------------------------------------------------------------------
# FFM-09
# ---------------------------------------------------------------------------


def test_FFM_09_method_change_allowed_while_entered_or_acknowledged_audited_and_prospective(
    admin_client: TestClient, so_session: Session
) -> None:
    w = _world(admin_client)
    order = _create_order(admin_client, w)
    assert order["status"] == 20
    assert order["fulfilment_method_code"] == "STANDARD"

    # Change while Entered -> 200, snapshot switches, audit event written.
    changed = _patch_order(
        admin_client, order["id"], {"fulfilment_method_id": str(SERVICE_FULFILMENT_METHOD_ID)}
    )
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert body["fulfilment_method_code"] == "SERVICE"
    assert body["fulfilment_non_stock_invoicing"] == "STRAIGHT_TO_INVOICE"
    assert body["fulfilment_invoice_timing"] == "ON_ACKNOWLEDGEMENT"
    assert body["line_net_total"] == order["line_net_total"]
    assert body["lines"][0]["quantity_allocated"] == "0.0000"

    so_session.expire_all()
    events = [
        event
        for event in so_session.execute(
            select(AuditEvent).where(AuditEvent.action == "sales_order.fulfilment_method_changed")
        ).scalars()
    ]
    assert len(events) == 1
    assert events[0].before_values is not None
    assert events[0].after_values is not None
    assert events[0].before_values["fulfilment_method_code"] == "STANDARD"
    assert events[0].after_values["fulfilment_method_code"] == "SERVICE"

    # Acknowledge, then change while Acknowledged -> allowed.
    ack_headers = idempotency_headers()
    acknowledged = admin_client.post(
        f"/api/v1/sales-orders/{order['id']}/acknowledge", json={}, headers=ack_headers
    )
    assert acknowledged.status_code == 200, acknowledged.text
    assert acknowledged.json()["status"] == 30
    back = _patch_order(
        admin_client, order["id"], {"fulfilment_method_id": str(STANDARD_FULFILMENT_METHOD_ID)}
    )
    assert back.status_code == 200, back.text
    assert back.json()["fulfilment_method_code"] == "STANDARD"

    # Once allocated (40), a method change is refused and nothing is altered.
    stored = so_session.get(SalesOrder, uuid.UUID(order["id"]))
    assert stored is not None
    stored.status = 40
    so_session.commit()
    so_session.expire_all()
    refused = _patch_order(
        admin_client, order["id"], {"fulfilment_method_id": str(SERVICE_FULFILMENT_METHOD_ID)}
    )
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["details"]["reason"] == "fulfilment_method_locked"
    unchanged = _get_order(admin_client, order["id"])
    assert unchanged["fulfilment_method_code"] == "STANDARD"

    so_session.expire_all()
    actions = [
        event.action
        for event in so_session.execute(
            select(AuditEvent).where(AuditEvent.action == "sales_order.fulfilment_method_changed")
        ).scalars()
    ]
    assert len(actions) == 2


# ---------------------------------------------------------------------------
# FFM-10
# ---------------------------------------------------------------------------


def test_FFM_10_method_in_use_cannot_be_deleted_only_deactivated(
    admin_client: TestClient,
) -> None:
    w = _world(admin_client)
    custom = _create_method(admin_client, code="CUSTOM")
    patched = admin_client.patch(
        f"/api/v1/customers/{w['customer']['id']}",
        json={"fulfilment_method_id": custom["id"]},
        headers={**idempotency_headers(), "If-Match": f'"{w["customer"]["version"]}"'},
    )
    assert patched.status_code == 200, patched.text

    refused = admin_client.delete(
        f"/api/v1/fulfilment-methods/{custom['id']}",
        headers=idempotency_headers(),
    )
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["details"]["reason"] == "fulfilment_method_in_use"

    # Method used by an order is also protected.
    order_method = _create_method(admin_client, code="ORDERM")
    order = _create_order(admin_client, w, fulfilment_method_id=order_method["id"])
    assert order["fulfilment_method_code"] == "ORDERM"
    custom_order = _create_order(admin_client, w, fulfilment_method_id=custom["id"])
    assert custom_order["fulfilment_method_code"] == "CUSTOM"
    order_refused = admin_client.delete(
        f"/api/v1/fulfilment-methods/{order_method['id']}",
        headers=idempotency_headers(),
    )
    assert order_refused.status_code == 409, order_refused.text

    # An unused method can be deleted.
    unused = _create_method(admin_client, code="UNUSED")
    deleted = admin_client.delete(
        f"/api/v1/fulfilment-methods/{unused['id']}",
        headers=idempotency_headers(),
    )
    assert deleted.status_code == 204, deleted.text
    assert admin_client.get(f"/api/v1/fulfilment-methods/{unused['id']}").status_code == 404

    # Deactivate the customer's method; the existing order snapshot keeps working.
    deactivated = admin_client.post(
        f"/api/v1/fulfilment-methods/{custom['id']}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    existing = _get_order(admin_client, custom_order["id"])
    assert existing["fulfilment_method_code"] == "CUSTOM"
    still = admin_client.get(f"/api/v1/customers/{w['customer']['id']}")
    assert still.status_code == 200
    # The inactive customer method cannot be newly assigned.
    fresh_customer = admin_client.post(
        "/api/v1/customers",
        json={
            "code": "CUS-NEW",
            "name": "New customer",
            "fulfilment_method_id": custom["id"],
        },
        headers=idempotency_headers(),
    )
    assert fresh_customer.status_code == 422, fresh_customer.text
    assert fresh_customer.json()["error"]["details"]["reason"] == "inactive_fulfilment_method"
    explicit_order = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "fulfilment_method_id": custom["id"],
            "lines": [_line(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert explicit_order.status_code == 422, explicit_order.text
    assert explicit_order.json()["error"]["details"]["reason"] == "inactive_fulfilment_method"
    # A new order for that customer falls back to the company default instead.
    fallback = _create_order(admin_client, w)
    assert fallback["fulfilment_method_code"] == "STANDARD"

    # Company default: cannot be deactivated, can be changed and is audited.
    default = admin_client.get("/api/v1/fulfilment-methods/company-default")
    assert default.status_code == 200, default.text
    assert default.json()["code"] == "STANDARD"
    standard_id = default.json()["id"]
    blocked_default = admin_client.post(
        f"/api/v1/fulfilment-methods/{standard_id}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert blocked_default.status_code == 409, blocked_default.text
    service_method = _methods(admin_client)["SERVICE"]
    changed_default = admin_client.patch(
        "/api/v1/fulfilment-methods/company-default",
        json={"fulfilment_method_id": service_method["id"]},
        headers=idempotency_headers(),
    )
    assert changed_default.status_code == 200, changed_default.text
    assert changed_default.json()["code"] == "SERVICE"
    assert (
        admin_client.get("/api/v1/fulfilment-methods/company-default").json()["code"] == "SERVICE"
    )


# ---------------------------------------------------------------------------
# FFM-13
# ---------------------------------------------------------------------------


def test_FFM_13_required_on_every_route_and_cannot_be_cleared(
    admin_client: TestClient, so_session: Session
) -> None:
    w = _world(admin_client)

    # API create: explicit null rejected; omitted inherits and is accepted.
    missing = admin_client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": w["customer"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "fulfilment_method_id": None,
            "lines": [_line(w["product"]["id"])],
        },
        headers=idempotency_headers(),
    )
    assert missing.status_code == 422, missing.text
    assert missing.json()["error"]["details"]["reason"] == "fulfilment_method_required"
    order = _create_order(admin_client, w)
    assert order["fulfilment_method_id"]

    # API update: supplied null is rejected and the stored method remains.
    cleared = _patch_order(admin_client, order["id"], {"fulfilment_method_id": None})
    assert cleared.status_code == 422, cleared.text
    assert cleared.json()["error"]["details"]["reason"] == "fulfilment_method_required"
    unchanged = _get_order(admin_client, order["id"])
    assert unchanged["fulfilment_method_id"] == order["fulfilment_method_id"]

    # Import engine path: the shared service rejects a row that tries to save
    # an order without a method, and the whole import rolls back.
    def handler(row: ImportRow, context: ImportContext) -> None:
        _ = row
        SalesOrderService(context.session).create(
            "admin",
            customer_id=uuid.UUID(w["customer"]["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            lines=[LineInput(product_id=uuid.UUID(w["product"]["id"]), quantity=Decimal("1"))],
            fulfilment_method_id=None,
        )

    definition = ImportDefinition(
        key="sales_order_test",
        label="Test sales order import",
        columns=(ImportColumn("customer_code"),),
        handler=handler,
    )
    registry = ImportDefinitionRegistry([definition])
    so_session.expire_all()
    outcome = ImportBatchService(so_session, registry=registry, actor="admin").execute(
        definition_key="sales_order_test",
        mode=ImportMode.CREATE,
        file_name="orders.csv",
        content=f"customer_code\n{w['customer']['code']}\n".encode(),
    )
    assert outcome.success is False
    assert any("fulfilment" in error.message.lower() for error in outcome.errors)
    so_session.expire_all()
    rows = so_session.execute(select(SalesOrder)).scalars().all()
    # Only the API-created order exists; the import row rolled back.
    assert len(rows) == 1
    assert rows[0].fulfilment_method_id is not None

    # Quotation conversion / any other shared-service caller: a direct service
    # call without a method is refused the same way (no quotation module yet).
    from app.core.errors import UnprocessableError

    try:
        SalesOrderService(so_session).create(
            "admin",
            customer_id=uuid.UUID(w["customer"]["id"]),
            warehouse_id=uuid.UUID(w["warehouse"]["id"]),
            lines=[LineInput(product_id=uuid.UUID(w["product"]["id"]), quantity=Decimal("1"))],
            fulfilment_method_id=None,
        )
    except UnprocessableError as exc:
        assert exc.details and exc.details["reason"] == "fulfilment_method_required"
    else:  # pragma: no cover - the rule must reject
        raise AssertionError("service accepted an order without a fulfilment method")

    # Customer-route validation uses the same active-method rule.
    missing_customer_method = admin_client.post(
        "/api/v1/customers",
        json={
            "code": "CUS-BAD",
            "name": "Bad method",
            "fulfilment_method_id": str(uuid.uuid4()),
        },
        headers=idempotency_headers(),
    )
    assert missing_customer_method.status_code == 422
    assert _audit_actions(so_session)


def test_FFM_13_migration_backfills_existing_orders_to_company_default(
    admin_client: TestClient, platform_engine: Any
) -> None:
    """Existing orders gain Standard's method and snapshot on upgrade."""

    import os
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    from app.core.config import get_settings

    w = _world(admin_client)
    order = _create_order(admin_client, w)

    backend = Path(__file__).resolve().parents[3]
    config = Config(str(backend / "alembic.ini"))
    config.set_main_option("script_location", str(backend / "alembic"))
    test_url = os.environ["WAREHOUSE2_TEST_DATABASE_URL"]
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_url
    get_settings.cache_clear()
    engine = create_engine(test_url)
    try:
        _ = platform_engine
        command.downgrade(config, "20261228_0065")
        command.upgrade(config, "head")
        with engine.connect() as connection:
            row = connection.execute(
                text(
                    "SELECT fulfilment_method_id, fulfilment_method_code, "
                    "fulfilment_method_name, fulfilment_allocation_mode, "
                    "fulfilment_ship_complete, fulfilment_non_stock_invoicing, "
                    "fulfilment_invoice_timing FROM sales_order WHERE id = :id"
                ),
                {"id": order["id"]},
            ).one()
        assert str(row.fulfilment_method_id) == str(STANDARD_FULFILMENT_METHOD_ID)
        assert row.fulfilment_method_code == "STANDARD"
        assert row.fulfilment_method_name == "Standard"
        assert row.fulfilment_allocation_mode == "AUTOMATIC"
        assert row.fulfilment_ship_complete is False
        assert row.fulfilment_non_stock_invoicing == "WITH_GOODS"
        assert row.fulfilment_invoice_timing == "ON_DESPATCH"
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()


def test_fulfilment_method_crud_is_audited(admin_client: TestClient, so_session: Session) -> None:
    created = _create_method(admin_client, code="AUDIT1", name="Audit one")
    updated = _patch_method(
        admin_client, created["id"], {"name": "Audit one updated", "ship_complete": True}
    )
    assert updated.status_code == 200, updated.text
    deactivated = admin_client.post(
        f"/api/v1/fulfilment-methods/{created['id']}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    so_session.expire_all()
    actions = {
        event.action
        for event in so_session.execute(select(AuditEvent)).scalars()
        if event.entity_type == "fulfilment_method"
    }
    assert {
        "sales.fulfilment_method_created",
        "sales.fulfilment_method_updated",
        "sales.fulfilment_method_deactivated",
    } <= actions
