"""Every master-data write leaves an audit record (X-19)."""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_product_category,
    create_product_type,
    create_uom,
    create_warehouse,
    idempotency_headers,
)


def test_master_data_writes_are_audited(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client, code="EA")
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-AUDIT")
    warehouse = create_warehouse(admin_client, code="WH-AUDIT")
    create_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    category = create_product_category(admin_client, code="AUD", name="Audit category")
    product_type = create_product_type(admin_client, code="AUDTYPE", name="Audit type")

    updated = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"description": "Audited change"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text

    category_updated = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"name": "Audited category"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert category_updated.status_code == 200, category_updated.text

    type_updated = admin_client.patch(
        f"/api/v1/product-types/{product_type['code']}",
        json={"requires_refrigeration": True},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert type_updated.status_code == 200, type_updated.text

    linked = admin_client.post(
        "/api/v1/product-warehouses",
        json={"product_id": product["id"], "warehouse_id": warehouse["id"]},
        headers=idempotency_headers(),
    )
    assert linked.status_code == 201, linked.text

    actions = set(masterdata_session.execute(select(AuditEvent.action)).scalars().all())
    assert {
        "catalog.uom_created",
        "catalog.product_created",
        "catalog.product_category_created",
        "catalog.product_category_updated",
        "catalog.product_type_created",
        "catalog.product_type_updated",
        "warehouse.warehouse_created",
        "warehouse.location_created",
        "catalog.product_updated",
        "warehouse.product_linked",
    } <= actions

    product_update = masterdata_session.execute(
        select(AuditEvent)
        .where(AuditEvent.action == "catalog.product_updated")
        .order_by(AuditEvent.id.desc())
    ).scalar_one()
    assert product_update.actor == "admin"
    assert product_update.before_values is not None
    assert product_update.after_values is not None
    assert product_update.after_values["description"] == "Audited change"
