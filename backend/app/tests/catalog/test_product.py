"""Product master data, tracking policy, immutability and lifecycle (P2I-35, X-20)."""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.catalog.service import ProductService
from app.domains.warehouse.service import ProductWarehouseService
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_product_category,
    create_uom,
    create_warehouse,
    ensure_product_category,
    ensure_product_type,
    idempotency_headers,
)


def test_unique_product_sku_is_rejected(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    create_product(admin_client, uom_id=uom["id"], sku="SKU-001")
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)

    duplicate = admin_client.post(
        "/api/v1/products",
        json={
            "sku": "sku-001",
            "description": "Duplicate",
            "category_code": category["code"],
            "type_code": product_type["code"],
            "uom_id": uom["id"],
            "lead_time_days": 1,
        },
        headers=idempotency_headers(),
    )

    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["details"]["field"] == "sku"


def test_P2I_35_product_weight_and_volume_are_non_negative(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client)
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)
    base = {
        "category_code": category["code"],
        "type_code": product_type["code"],
        "uom_id": uom["id"],
        "lead_time_days": 1,
    }

    negative_net = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-NEG-W",
            "description": "Negative net weight",
            "net_weight_kg": "-0.001",
        },
        headers=idempotency_headers(),
    )
    negative_gross = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-NEG-G",
            "description": "Negative gross weight",
            "gross_weight_kg": "-0.001",
        },
        headers=idempotency_headers(),
    )
    negative_volume = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-NEG-V",
            "description": "Negative volume",
            "unit_volume_m3": "-0.001",
        },
        headers=idempotency_headers(),
    )
    assert negative_net.status_code == 422
    assert negative_gross.status_code == 422
    assert negative_volume.status_code == 422

    zero = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-ZERO",
        net_weight_kg="0",
        gross_weight_kg="0",
        unit_volume_m3="0",
    )
    assert Decimal(zero["net_weight_kg"]) == 0
    assert Decimal(zero["gross_weight_kg"]) == 0
    assert Decimal(zero["unit_volume_m3"]) == 0

    service = ProductService(masterdata_session)
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            sku="SKU-SERVICE-NEG",
            description="Negative weight",
            category_code=category["code"],
            type_code=product_type["code"],
            uom_id=uuid.UUID(uom["id"]),
            net_weight_kg=Decimal("-1"),
        )
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            sku="SKU-SERVICE-ZERO-LEAD",
            description="Zero lead time",
            category_code=category["code"],
            type_code=product_type["code"],
            uom_id=uuid.UUID(uom["id"]),
            lead_time_days=0,
        )


def test_X_20_referenced_product_is_deactivated_not_deleted(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-X20")
    warehouse = create_warehouse(admin_client, code="WH-X20")

    ProductWarehouseService(masterdata_session).link(
        actor="test",
        product_id=uuid.UUID(product["id"]),
        warehouse_id=uuid.UUID(warehouse["id"]),
    )
    masterdata_session.commit()

    deleted = admin_client.delete(f"/api/v1/products/{product['id']}")
    assert deleted.status_code == 405

    deactivated = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False

    detail = admin_client.get(f"/api/v1/products/{product['id']}")
    assert detail.status_code == 200
    assert detail.json()["is_active"] is False


def test_product_sku_is_immutable_after_use(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-ORIGINAL")
    warehouse = create_warehouse(admin_client, code="WH-SKU")
    create_location(admin_client, warehouse_id=warehouse["id"], code="A-01")

    renamed_before_use = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"sku": "SKU-RENAMED"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed_before_use.status_code == 200, renamed_before_use.text
    assert renamed_before_use.json()["sku"] == "SKU-RENAMED"

    ProductWarehouseService(masterdata_session).link(
        actor="test",
        product_id=uuid.UUID(product["id"]),
        warehouse_id=uuid.UUID(warehouse["id"]),
    )
    masterdata_session.commit()

    refused = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"sku": "SKU-AFTER-USE"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert refused.status_code == 409
    assert "immutable" in refused.json()["error"]["message"].lower()


def test_product_tracking_policy_is_validated(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)
    base = {
        "description": "Tracked",
        "category_code": category["code"],
        "type_code": product_type["code"],
        "uom_id": uom["id"],
        "lead_time_days": 1,
    }

    missing_policy = admin_client.post(
        "/api/v1/products",
        json={**base, "sku": "SKU-LOT-NO-POLICY", "lot_tracked": True},
        headers=idempotency_headers(),
    )
    both = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-BOTH",
            "lot_tracked": True,
            "lot_policy": "FEFO",
            "serial_tracked": True,
        },
        headers=idempotency_headers(),
    )
    policy_without_lot = admin_client.post(
        "/api/v1/products",
        json={**base, "sku": "SKU-POLICY-NO-LOT", "lot_policy": "FIFO"},
        headers=idempotency_headers(),
    )
    assert missing_policy.status_code == 422
    assert both.status_code == 422
    assert policy_without_lot.status_code == 422

    valid = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-LOT-VALID",
        lot_tracked=True,
        lot_policy="FEFO",
    )
    assert valid["lot_policy"] == "FEFO"

    policy_on_untracked_update = admin_client.patch(
        f"/api/v1/products/{valid['id']}",
        json={"lot_tracked": False, "lot_policy": "FIFO"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert policy_on_untracked_update.status_code == 422


def test_product_requires_an_existing_uom(admin_client: TestClient) -> None:
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)
    response = admin_client.post(
        "/api/v1/products",
        json={
            "sku": "SKU-NO-UOM",
            "description": "No UoM",
            "category_code": category["code"],
            "type_code": product_type["code"],
            "uom_id": str(uuid.uuid4()),
            "lead_time_days": 1,
        },
        headers=idempotency_headers(),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "unprocessable"


def test_product_etag_and_idempotent_update(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-ETAG")
    key = str(uuid.uuid4())
    headers = {"Idempotency-Key": key, "If-Match": '"1"'}

    first = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"retail_price": "12.5000"},
        headers=headers,
    )
    replay = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"retail_price": "12.5000"},
        headers=headers,
    )

    assert first.status_code == 200, first.text
    assert first.headers["ETag"] == '"2"'
    assert replay.status_code == 200
    assert replay.json() == first.json()
    assert replay.headers["ETag"] == '"2"'

    stale = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"retail_price": "99.0000"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert stale.status_code == 409


def test_product_list_filters(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    fast = create_product_category(admin_client, code="FAST", name="Fasteners")
    slow = create_product_category(admin_client, code="SLOW", name="Slow moving")
    product_type = ensure_product_type(admin_client)
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-FAST",
        category_code=fast["code"],
        type_code=product_type["code"],
    )
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-SLOW",
        category_code=slow["code"],
        type_code=product_type["code"],
    )

    filtered = admin_client.get("/api/v1/products", params={"filter": "category_code:FAST"})
    assert filtered.status_code == 200
    assert [item["sku"] for item in filtered.json()["data"]] == ["SKU-FAST"]

    by_code = admin_client.get("/api/v1/products", params={"category": "FAST"})
    assert [item["sku"] for item in by_code.json()["data"]] == ["SKU-FAST"]

    by_category = admin_client.get("/api/v1/products", params={"category": slow["code"]})
    assert [item["sku"] for item in by_category.json()["data"]] == ["SKU-SLOW"]

    by_type = admin_client.get("/api/v1/products", params={"type": "STANDARD"})
    assert len(by_type.json()["data"]) == 2

    searched = admin_client.get("/api/v1/products", params={"search": "SLOW"})
    assert [item["sku"] for item in searched.json()["data"]] == ["SKU-SLOW"]
