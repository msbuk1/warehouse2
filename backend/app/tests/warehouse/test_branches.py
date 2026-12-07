"""Additional warehouse branches: detail, filters, missing records and races."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.warehouse.service import (
    LocationService,
    ProductWarehouseService,
    WarehouseService,
)
from app.tests.masterdata_helpers import (
    create_location,
    create_product,
    create_uom,
    create_warehouse,
    idempotency_headers,
)


def test_warehouse_detail_update_and_list_branches(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    warehouse = create_warehouse(admin_client, code="WH-BRANCH")
    detail = admin_client.get(f"/api/v1/warehouses/{warehouse['id']}")
    assert detail.status_code == 200
    assert detail.headers["ETag"] == '"1"'

    updated = admin_client.patch(
        f"/api/v1/warehouses/{warehouse['id']}",
        json={"name": "Renamed", "is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "Renamed"
    assert updated.json()["is_active"] is False

    searched = admin_client.get("/api/v1/warehouses", params={"search": "renamed"})
    assert [item["code"] for item in searched.json()["data"]] == ["WH-BRANCH"]
    inactive = admin_client.get("/api/v1/warehouses", params={"is_active": False})
    assert [item["code"] for item in inactive.json()["data"]] == ["WH-BRANCH"]
    by_name = admin_client.get("/api/v1/warehouses", params={"filter": "name:Renamed"})
    assert len(by_name.json()["data"]) == 1
    by_active = admin_client.get("/api/v1/warehouses", params={"filter": "is_active:false"})
    assert len(by_active.json()["data"]) == 1
    invalid = admin_client.get("/api/v1/warehouses", params={"filter": "unknown:value"})
    assert invalid.status_code == 422

    first = create_warehouse(admin_client, code="WH-FIRST")
    second = create_warehouse(admin_client, code="WH-SECOND")
    duplicate = admin_client.patch(
        f"/api/v1/warehouses/{second['id']}",
        json={"code": first["code"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert duplicate.status_code == 409

    service = WarehouseService(masterdata_session)
    with pytest.raises(NotFoundError):
        service.get(uuid.uuid4())

    race = WarehouseService(masterdata_session)
    monkeypatch.setattr(race, "get_by_code", lambda code: None)
    with pytest.raises(ConflictError):
        race.create(actor="test", code="WH-FIRST", name="Duplicate")


def test_location_branches(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    warehouse = create_warehouse(admin_client, code="WH-LOCATION")
    location = create_location(
        admin_client,
        warehouse_id=warehouse["id"],
        code="A-01",
        name="Front bay",
        zone="A",
        rack="01",
        shelf="02",
        capacity_weight_kg="100.0000",
        capacity_volume_m3="2.5000",
    )
    detail = admin_client.get(f"/api/v1/locations/{location['id']}")
    assert detail.status_code == 200
    assert detail.headers["ETag"] == '"1"'

    updated = admin_client.patch(
        f"/api/v1/locations/{location['id']}",
        json={
            "name": "Rear bay",
            "zone": "B",
            "rack": "02",
            "shelf": "03",
            "capacity_weight_kg": "50.0000",
            "capacity_volume_m3": "1.0000",
            "is_virtual": True,
            "is_active": False,
        },
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["is_virtual"] is True
    assert updated.json()["is_active"] is False

    unknown_warehouse = admin_client.post(
        "/api/v1/locations",
        json={"warehouse_id": str(uuid.uuid4()), "code": "A-01"},
        headers=idempotency_headers(),
    )
    assert unknown_warehouse.status_code == 422

    too_precise = admin_client.post(
        "/api/v1/locations",
        json={
            "warehouse_id": warehouse["id"],
            "code": "A-02",
            "capacity_weight_kg": "1.12345",
        },
        headers=idempotency_headers(),
    )
    assert too_precise.status_code == 422

    searched = admin_client.get("/api/v1/locations", params={"search": "rear"})
    assert [item["code"] for item in searched.json()["data"]] == ["A-01"]
    by_zone = admin_client.get("/api/v1/locations", params={"filter": "zone:B"})
    assert [item["code"] for item in by_zone.json()["data"]] == ["A-01"]
    by_rack = admin_client.get("/api/v1/locations", params={"filter": "rack:02"})
    assert len(by_rack.json()["data"]) == 1
    by_shelf = admin_client.get("/api/v1/locations", params={"filter": "shelf:03"})
    assert len(by_shelf.json()["data"]) == 1
    by_virtual = admin_client.get("/api/v1/locations", params={"filter": "is_virtual:true"})
    assert len(by_virtual.json()["data"]) == 1
    by_active = admin_client.get("/api/v1/locations", params={"filter": "is_active:false"})
    assert len(by_active.json()["data"]) == 1
    by_code = admin_client.get("/api/v1/locations", params={"filter": "code:A-01"})
    assert len(by_code.json()["data"]) == 1
    active_only = admin_client.get("/api/v1/locations", params={"is_active": True})
    assert active_only.json()["data"] == []
    invalid_uuid = admin_client.get(
        "/api/v1/locations", params={"filter": "warehouse_id:not-a-uuid"}
    )
    assert invalid_uuid.status_code == 422

    service = LocationService(masterdata_session)
    with pytest.raises(NotFoundError):
        service.get(uuid.uuid4())
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            warehouse_id=uuid.UUID(warehouse["id"]),
            code="A-04",
            capacity_weight_kg="-1",
        )
    with pytest.raises(UnprocessableError):
        WarehouseService(masterdata_session).create(actor="test", code="   ", name="Blank")

    race = LocationService(masterdata_session)
    monkeypatch.setattr(race, "get_by_code", lambda **kwargs: None)
    with pytest.raises(ConflictError):
        race.create(
            actor="test",
            warehouse_id=uuid.UUID(warehouse["id"]),
            code="A-01",
        )


def test_product_warehouse_link_errors(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-LINK-ERR")
    warehouse = create_warehouse(admin_client, code="WH-LINK-ERR")
    service = ProductWarehouseService(masterdata_session)

    assert service.list_for_product(uuid.UUID(product["id"])) == []
    with pytest.raises(UnprocessableError):
        service.link(
            actor="test",
            product_id=uuid.uuid4(),
            warehouse_id=uuid.UUID(warehouse["id"]),
        )
    with pytest.raises(UnprocessableError):
        service.link(
            actor="test",
            product_id=uuid.UUID(product["id"]),
            warehouse_id=uuid.uuid4(),
        )

    service.link(
        actor="test",
        product_id=uuid.UUID(product["id"]),
        warehouse_id=uuid.UUID(warehouse["id"]),
    )
    masterdata_session.commit()

    race = ProductWarehouseService(masterdata_session)
    monkeypatch.setattr(race, "get_for_pair", lambda **kwargs: None)
    with pytest.raises(ConflictError):
        race.link(
            actor="test",
            product_id=uuid.UUID(product["id"]),
            warehouse_id=uuid.UUID(warehouse["id"]),
        )
