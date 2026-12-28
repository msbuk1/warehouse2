"""Post-build warehouse amendments (features 04, migration 0018).

Covers warehouse address (X-33), location_type with is_virtual derivation
(P2I-40) and product/warehouse allow_negative_stock + default location
(P2I-38/P2I-39).
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi.testclient import TestClient

from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    idempotency_headers,
)


def test_warehouse_address_roundtrip(admin_client: TestClient) -> None:
    created = create_warehouse(
        admin_client, code="WH-ADDR", address="Unit 4, 12 Industrial Way, Leeds"
    )
    assert created["address"] == "Unit 4, 12 Industrial Way, Leeds"

    updated = admin_client.patch(
        f"/api/v1/warehouses/{created['id']}",
        json={"address": "Unit 9, Dock Road"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["address"] == "Unit 9, Dock Road"

    plain = create_warehouse(admin_client, code="WH-NOADDR")
    assert plain["address"] is None


def test_goods_in_instructions_are_kept_cleared_and_limited(admin_client: TestClient) -> None:
    text = "Goods in 08:00 to 15:30.\nBook a slot first."
    warehouse = create_warehouse(admin_client, code="WH-GOODS", goods_in_instructions=f" {text}\n")
    assert warehouse["goods_in_instructions"] == text
    url = f"/api/v1/warehouses/{warehouse['id']}"

    def patch(**fields: Any) -> Any:
        version = admin_client.get(url).json()["version"]
        headers = {**idempotency_headers(), "If-Match": f'"{version}"'}
        return admin_client.patch(url, json=fields, headers=headers)

    assert patch(name="Renamed").json()["goods_in_instructions"] == text
    assert patch(goods_in_instructions="x" * 501).status_code == 422
    for blank in (None, "  "):
        assert patch(goods_in_instructions=text).json()["goods_in_instructions"] == text
        assert patch(goods_in_instructions=blank).json()["goods_in_instructions"] is None


def test_P2I_40_location_type_derives_is_virtual(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-TYPES")

    damaged = create_location(
        admin_client, warehouse_id=warehouse["id"], code="DAM-1", location_type="DAMAGED"
    )
    assert damaged["location_type"] == "DAMAGED"
    assert damaged["is_virtual"] is True

    qc = create_location(
        admin_client, warehouse_id=warehouse["id"], code="QC-1", location_type="QC_HOLD"
    )
    assert qc["is_virtual"] is True

    standard = create_location(
        admin_client, warehouse_id=warehouse["id"], code="A-01", location_type="STANDARD"
    )
    assert standard["location_type"] == "STANDARD"
    assert standard["is_virtual"] is False

    defaulted = create_location(admin_client, warehouse_id=warehouse["id"], code="A-02")
    assert defaulted["location_type"] == "STANDARD"
    assert defaulted["is_virtual"] is False

    # Legacy bare is_virtual=True keeps working and maps to a virtual type.
    legacy = create_location(
        admin_client, warehouse_id=warehouse["id"], code="LEGACY", is_virtual=True
    )
    assert legacy["is_virtual"] is True
    assert legacy["location_type"] == "IN_TRANSIT"

    # Type wins over a contradictory is_virtual on update.
    retyped = admin_client.patch(
        f"/api/v1/locations/{standard['id']}",
        json={"location_type": "PICKING", "is_virtual": True},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert retyped.status_code == 200, retyped.text
    assert retyped.json()["location_type"] == "PICKING"
    assert retyped.json()["is_virtual"] is False

    # Clearing virtual via is_virtual=False returns a virtual row to STANDARD.
    unvirtualised = admin_client.patch(
        f"/api/v1/locations/{damaged['id']}",
        json={"is_virtual": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert unvirtualised.status_code == 200, unvirtualised.text
    assert unvirtualised.json()["location_type"] == "STANDARD"
    assert unvirtualised.json()["is_virtual"] is False

    # Sellable stock follows the type derivation.
    sellable = admin_client.get(
        "/api/v1/locations",
        params={"warehouse_id": warehouse["id"], "sellable_only": True},
    )
    codes = {row["code"] for row in sellable.json()["data"]}
    assert codes == {"A-01", "A-02", "DAM-1"}


def test_P2I_40_location_type_filter(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-TYPEFILTER")
    create_location(admin_client, warehouse_id=warehouse["id"], code="BULK-1", location_type="BULK")
    create_location(admin_client, warehouse_id=warehouse["id"], code="A-01")
    filtered = admin_client.get(
        "/api/v1/locations",
        params={"warehouse_id": warehouse["id"], "filter": "location_type:BULK"},
    )
    assert filtered.status_code == 200, filtered.text
    assert [row["code"] for row in filtered.json()["data"]] == ["BULK-1"]

    bad = admin_client.get("/api/v1/locations", params={"filter": "location_type:PORTAL"})
    assert bad.status_code == 422


def test_P2I_40_unknown_location_type_is_rejected(admin_client: TestClient) -> None:
    warehouse = create_warehouse(admin_client, code="WH-BADTYPE")
    response = admin_client.post(
        "/api/v1/locations",
        json={
            "warehouse_id": warehouse["id"],
            "code": "X-01",
            "location_type": "PORTAL",
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 422


def test_P2I_38_P2I_39_product_warehouse_flags(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-PW-FLAGS")
    warehouse = create_warehouse(admin_client, code="WH-PW")
    other_warehouse = create_warehouse(admin_client, code="WH-PW-OTHER")
    location = create_location(
        admin_client, warehouse_id=warehouse["id"], code="A-01", name="Pick bay"
    )
    other_location = create_location(admin_client, warehouse_id=other_warehouse["id"], code="B-01")

    # A default location from another warehouse is rejected at link time.
    refused = admin_client.post(
        "/api/v1/product-warehouses",
        json={
            "product_id": product["id"],
            "warehouse_id": warehouse["id"],
            "default_location_id": other_location["id"],
        },
        headers=idempotency_headers(),
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["field"] == "default_location_id"

    created = admin_client.post(
        "/api/v1/product-warehouses",
        json={
            "product_id": product["id"],
            "warehouse_id": warehouse["id"],
            "allow_negative_stock": True,
            "default_location_id": location["id"],
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    body: dict[str, Any] = created.json()
    assert body["allow_negative_stock"] is True
    assert body["default_location_id"] == location["id"]
    assert body["default_location_code"] == "A-01"
    assert body["default_location_name"] == "Pick bay"
    assert body["version"] == 1

    # The list view carries the same derived code/name (not just the UUID).
    listed = admin_client.get("/api/v1/product-warehouses", params={"product_id": product["id"]})
    assert listed.status_code == 200, listed.text
    listed_rows = {row["id"]: row for row in listed.json()["data"]}
    assert listed_rows[body["id"]]["default_location_code"] == "A-01"
    assert listed_rows[body["id"]]["default_location_name"] == "Pick bay"

    # Defaults: negative stock disallowed, no default location.
    plain_product = create_product(admin_client, uom_id=uom["id"], sku="SKU-PW-PLAIN")
    plain = admin_client.post(
        "/api/v1/product-warehouses",
        json={"product_id": plain_product["id"], "warehouse_id": warehouse["id"]},
        headers=idempotency_headers(),
    )
    assert plain.status_code == 201, plain.text
    assert plain.json()["allow_negative_stock"] is False
    assert plain.json()["default_location_id"] is None
    assert plain.json()["default_location_code"] is None
    assert plain.json()["default_location_name"] is None

    # An explicit null also falls back to the server default (the create
    # field is nullable-with-None-default so generated clients mark it
    # optional; None coerces to False in the service).
    null_product = create_product(admin_client, uom_id=uom["id"], sku="SKU-PW-NULL")
    nulled = admin_client.post(
        "/api/v1/product-warehouses",
        json={
            "product_id": null_product["id"],
            "warehouse_id": warehouse["id"],
            "allow_negative_stock": None,
        },
        headers=idempotency_headers(),
    )
    assert nulled.status_code == 201, nulled.text
    assert nulled.json()["allow_negative_stock"] is False

    # PATCH updates the flags and rejects a cross-warehouse default location.
    bad_patch = admin_client.patch(
        f"/api/v1/product-warehouses/{body['id']}",
        json={"default_location_id": other_location["id"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert bad_patch.status_code == 422

    updated = admin_client.patch(
        f"/api/v1/product-warehouses/{body['id']}",
        json={"allow_negative_stock": False, "default_location_id": None},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["allow_negative_stock"] is False
    assert updated.json()["default_location_id"] is None
    assert updated.json()["default_location_code"] is None
    assert updated.json()["default_location_name"] is None
    assert updated.json()["version"] == 2

    missing_location = admin_client.patch(
        f"/api/v1/product-warehouses/{body['id']}",
        json={"default_location_id": str(uuid.uuid4())},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert missing_location.status_code == 422
