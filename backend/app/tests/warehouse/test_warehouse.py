"""Warehouse, location and product/warehouse link rules (P2I-26)."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import ConflictError
from app.domains.warehouse.service import LocationService, ProductWarehouseService
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    idempotency_headers,
)


def test_unique_warehouse_code_is_rejected(admin_client: TestClient) -> None:
    create_warehouse(admin_client, code="WH-1")

    duplicate = admin_client.post(
        "/api/v1/warehouses",
        json={"code": "wh-1", "name": "Duplicate"},
        headers=idempotency_headers(),
    )

    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["details"]["field"] == "code"


def test_warehouse_code_is_immutable_after_use(admin_client: TestClient) -> None:
    used = create_warehouse(admin_client, code="WH-USED")
    create_location(admin_client, warehouse_id=used["id"], code="A-01")

    refused = admin_client.patch(
        f"/api/v1/warehouses/{used['id']}",
        json={"code": "WH-NEW"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused.status_code == 409
    assert "immutable" in refused.json()["error"]["message"].lower()

    unused = create_warehouse(admin_client, code="WH-UNUSED")
    renamed = admin_client.patch(
        f"/api/v1/warehouses/{unused['id']}",
        json={"code": "WH-RENAMED"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["code"] == "WH-RENAMED"


def test_P2I_26_location_code_is_immutable_after_use(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-P2I26")
    location = create_location(admin_client, warehouse_id=warehouse["id"], code="A-01")

    refused = admin_client.patch(
        f"/api/v1/locations/{location['id']}",
        json={"code": "B-02"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["details"]["field"] == "code"
    assert "immutable" in refused.json()["error"]["message"].lower()

    renamed_display = admin_client.patch(
        f"/api/v1/locations/{location['id']}",
        json={"name": "Front bay", "zone": "A", "rack": "01", "shelf": "02"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed_display.status_code == 200, renamed_display.text
    assert renamed_display.json()["code"] == "A-01"
    assert renamed_display.json()["name"] == "Front bay"


def test_location_code_is_unique_per_warehouse(admin_client: TestClient) -> None:
    first = create_warehouse(admin_client, code="WH-ONE")
    second = create_warehouse(admin_client, code="WH-TWO")

    create_location(admin_client, warehouse_id=first["id"], code="A-01")

    duplicate = admin_client.post(
        "/api/v1/locations",
        json={"warehouse_id": first["id"], "code": "a-01"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409

    other_warehouse = create_location(admin_client, warehouse_id=second["id"], code="A-01")
    assert other_warehouse["warehouse_id"] == second["id"]

    listed = admin_client.get("/api/v1/locations", params={"warehouse_id": first["id"]})
    assert [item["code"] for item in listed.json()["data"]] == ["A-01"]


def test_virtual_locations_are_excluded_from_sellable_locations(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    warehouse = create_warehouse(admin_client, code="WH-VIRTUAL")
    physical = create_location(admin_client, warehouse_id=warehouse["id"], code="A-01", zone="A")
    create_location(admin_client, warehouse_id=warehouse["id"], code="DAMAGED", is_virtual=True)
    create_location(admin_client, warehouse_id=warehouse["id"], code="QC-HOLD", is_virtual=True)
    create_location(
        admin_client,
        warehouse_id=warehouse["id"],
        code="INACTIVE",
        is_active=False,
    )

    everything = admin_client.get("/api/v1/locations", params={"warehouse_id": warehouse["id"]})
    assert len(everything.json()["data"]) == 4

    sellable = admin_client.get(
        "/api/v1/locations",
        params={"warehouse_id": warehouse["id"], "sellable_only": True},
    )
    assert sellable.status_code == 200
    assert [item["code"] for item in sellable.json()["data"]] == ["A-01"]

    service_result = LocationService(masterdata_session).sellable_locations(
        warehouse_id=uuid.UUID(warehouse["id"])
    )
    assert [location.code for location in service_result] == ["A-01"]
    assert service_result[0].id == uuid.UUID(physical["id"])


def test_location_capacity_is_non_negative(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-CAPACITY")

    negative = admin_client.post(
        "/api/v1/locations",
        json={
            "warehouse_id": warehouse["id"],
            "code": "A-01",
            "capacity_weight_kg": "-1",
        },
        headers=idempotency_headers(),
    )
    assert negative.status_code == 422

    zero = create_location(
        admin_client,
        warehouse_id=warehouse["id"],
        code="A-02",
        capacity_weight_kg="0",
        capacity_volume_m3="0",
    )
    assert zero["capacity_weight_kg"] == "0.0000"


def test_location_etag_and_if_match(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-ETAG")
    location = create_location(admin_client, warehouse_id=warehouse["id"], code="A-01")

    detail = admin_client.get(f"/api/v1/locations/{location['id']}")
    assert detail.headers["ETag"] == '"1"'

    missing = admin_client.patch(
        f"/api/v1/locations/{location['id']}",
        json={"name": "Changed"},
        headers=idempotency_headers(),
    )
    assert missing.status_code == 409

    updated = admin_client.patch(
        f"/api/v1/locations/{location['id']}",
        json={"name": "Changed"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.headers["ETag"] == '"2"'
    assert updated.json()["version"] == 2


def test_product_warehouse_link_is_unique(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-LINK")
    warehouse = create_warehouse(admin_client, code="WH-LINK")
    service = ProductWarehouseService(masterdata_session)

    link = service.link(
        actor="test",
        product_id=uuid.UUID(product["id"]),
        warehouse_id=uuid.UUID(warehouse["id"]),
    )
    masterdata_session.commit()

    assert link.product_id == uuid.UUID(product["id"])
    assert len(service.list_for_product(uuid.UUID(product["id"]))) == 1

    with pytest.raises(ConflictError):
        service.link(
            actor="test",
            product_id=uuid.UUID(product["id"]),
            warehouse_id=uuid.UUID(warehouse["id"]),
        )


def test_product_warehouse_link_api(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-LINK-API")
    warehouse = create_warehouse(admin_client, code="WH-LINK-API")
    pair = {"product_id": product["id"], "warehouse_id": warehouse["id"]}
    key = str(uuid.uuid4())

    first = admin_client.post(
        "/api/v1/product-warehouses",
        json=pair,
        headers={"Idempotency-Key": key},
    )
    replay = admin_client.post(
        "/api/v1/product-warehouses",
        json=pair,
        headers={"Idempotency-Key": key},
    )
    assert first.status_code == 201, first.text
    assert replay.status_code == 201
    assert replay.json() == first.json()

    duplicate = admin_client.post(
        "/api/v1/product-warehouses",
        json=pair,
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409

    listed = admin_client.get("/api/v1/product-warehouses", params={"product_id": product["id"]})
    assert listed.status_code == 200
    assert len(listed.json()["data"]) == 1

    by_warehouse = admin_client.get(
        "/api/v1/product-warehouses", params={"warehouse_id": warehouse["id"]}
    )
    assert by_warehouse.status_code == 200
    assert len(by_warehouse.json()["data"]) == 1


def test_warehouse_list_filter_and_sort(admin_client: TestClient) -> None:
    create_warehouse(admin_client, code="WH-A")
    create_warehouse(admin_client, code="WH-B")

    filtered = admin_client.get("/api/v1/warehouses", params={"filter": "code:WH-B"})
    assert [item["code"] for item in filtered.json()["data"]] == ["WH-B"]

    sorted_response = admin_client.get("/api/v1/warehouses", params={"sort": "-code"})
    assert [item["code"] for item in sorted_response.json()["data"]] == [
        "WH-B",
        "WH-A",
    ]
