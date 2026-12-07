"""Additional catalog branches: conversions, filters, missing records and races."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Uom
from app.domains.catalog.service import ProductService, UomService
from app.tests.masterdata_helpers import (
    create_product,
    create_product_category,
    create_uom,
    ensure_product_category,
    ensure_product_type,
    idempotency_headers,
)


def test_uom_conversion_and_base_rules(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    each = create_uom(admin_client, code="EA", precision=0)
    pack = create_uom(admin_client, code="PACK", precision=0)
    box = create_uom(
        admin_client,
        code="BOX",
        precision=0,
        base_uom_id=each["id"],
        conversion_factor="12",
    )
    assert box["base_uom_id"] == each["id"]
    assert Decimal(box["conversion_factor"]) == 12

    factor_without_base = admin_client.post(
        "/api/v1/uoms",
        json={
            "code": "BAD-FACTOR",
            "description": "Bad",
            "precision": 0,
            "conversion_factor": "2",
        },
        headers=idempotency_headers(),
    )
    base_without_factor = admin_client.post(
        "/api/v1/uoms",
        json={
            "code": "BAD-BASE",
            "description": "Bad",
            "precision": 0,
            "base_uom_id": each["id"],
        },
        headers=idempotency_headers(),
    )
    unknown_base = admin_client.post(
        "/api/v1/uoms",
        json={
            "code": "BAD-UNKNOWN",
            "description": "Bad",
            "precision": 0,
            "base_uom_id": str(uuid.uuid4()),
            "conversion_factor": "2",
        },
        headers=idempotency_headers(),
    )
    assert factor_without_base.status_code == 422
    assert base_without_factor.status_code == 422
    assert unknown_base.status_code == 422

    self_base = admin_client.patch(
        f"/api/v1/uoms/{each['id']}",
        json={"base_uom_id": each["id"], "conversion_factor": "1"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert self_base.status_code == 422

    factor_only = admin_client.patch(
        f"/api/v1/uoms/{each['id']}",
        json={"conversion_factor": "2"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert factor_only.status_code == 422

    unknown_base_update = admin_client.patch(
        f"/api/v1/uoms/{each['id']}",
        json={"base_uom_id": str(uuid.uuid4()), "conversion_factor": "2"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert unknown_base_update.status_code == 422

    valid_update = admin_client.patch(
        f"/api/v1/uoms/{each['id']}",
        json={"base_uom_id": pack["id"], "conversion_factor": "2"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert valid_update.status_code == 200, valid_update.text
    assert Decimal(valid_update.json()["conversion_factor"]) == 2

    service = UomService(masterdata_session)
    with pytest.raises(NotFoundError):
        service.get(uuid.uuid4())
    with pytest.raises(UnprocessableError):
        service.validate_quantity(
            uom_id=uuid.UUID(each["id"]), value=Decimal("0"), allow_zero=False
        )
    with pytest.raises(UnprocessableError):
        service.validate_quantity(uom_id=uuid.UUID(each["id"]), value=Decimal("-1"))


def test_uom_list_branches(admin_client: TestClient) -> None:
    create_uom(admin_client, code="EA", description="Each", precision=0)
    create_uom(admin_client, code="KG", description="Kilogram", precision=3)

    searched = admin_client.get("/api/v1/uoms", params={"search": "kil"})
    assert [item["code"] for item in searched.json()["data"]] == ["KG"]

    inactive = admin_client.get("/api/v1/uoms", params={"is_active": False})
    assert inactive.json()["data"] == []

    by_active_filter = admin_client.get("/api/v1/uoms", params={"filter": "is_active:true"})
    assert len(by_active_filter.json()["data"]) == 2

    by_description = admin_client.get("/api/v1/uoms", params={"filter": "description:Kilogram"})
    assert [item["code"] for item in by_description.json()["data"]] == ["KG"]

    by_precision = admin_client.get("/api/v1/uoms", params={"filter": "precision:3"})
    assert [item["code"] for item in by_precision.json()["data"]] == ["KG"]

    invalid_precision = admin_client.get("/api/v1/uoms", params={"filter": "precision:many"})
    assert invalid_precision.status_code == 422

    invalid_field = admin_client.get("/api/v1/uoms", params={"filter": "unknown:value"})
    assert invalid_field.status_code == 422


def test_uom_create_race_is_reported_as_conflict(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    create_uom(admin_client, code="DUP")

    service = UomService(masterdata_session)
    monkeypatch.setattr(service, "get_by_code", lambda code: None)

    with pytest.raises(ConflictError):
        service.create(
            actor="test",
            code="DUP",
            description="Duplicate",
            precision=0,
        )


def test_uom_update_precision_and_active(admin_client: TestClient) -> None:
    uom = create_uom(admin_client, code="EA", precision=0)

    updated = admin_client.patch(
        f"/api/v1/uoms/{uom['id']}",
        json={"precision": 2, "is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["precision"] == 2
    assert updated.json()["is_active"] is False


def test_catalog_service_validation_branches(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    each = create_uom(admin_client, code="EA")
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)
    uom_service = UomService(masterdata_session)
    product_service = ProductService(masterdata_session)

    with pytest.raises(UnprocessableError):
        uom_service.create(actor="test", code="   ", description="Blank", precision=0)
    with pytest.raises(UnprocessableError):
        uom_service.update(actor="test", uom_id=uuid.UUID(each["id"]), precision=5)
    with pytest.raises(UnprocessableError):
        product_service.create(
            actor="test",
            sku="SKU-FLOAT",
            description="Float price",
            category_id=uuid.UUID(category["id"]),
            type_id=uuid.UUID(product_type["id"]),
            uom_id=uuid.UUID(each["id"]),
            retail_price=cast(Any, 1.5),
        )

    fixed = uuid.uuid4()
    self_uom = Uom(
        id=fixed,
        code="SELF",
        description="Self",
        precision=0,
        created_by="test",
        updated_by="test",
    )
    masterdata_session.add(self_uom)
    masterdata_session.commit()
    monkeypatch.setattr("app.domains.catalog.service.uuid.uuid4", lambda: fixed)
    with pytest.raises(UnprocessableError):
        uom_service.create(
            actor="test",
            code="NEW",
            description="New",
            precision=0,
            base_uom_id=fixed,
            conversion_factor="1",
        )


def test_product_update_fields_and_branches(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    each = create_uom(admin_client)
    kilogram = create_uom(admin_client, code="KG", precision=3)
    old_category = create_product_category(admin_client, code="OLD", name="Old category")
    new_category = create_product_category(admin_client, code="FAST", name="Fast category")
    product_type = ensure_product_type(admin_client)
    product = create_product(
        admin_client,
        uom_id=each["id"],
        sku="SKU-FIELDS",
        category_id=old_category["id"],
        type_id=product_type["id"],
    )

    updated = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={
            "description": "Updated",
            "category_id": new_category["id"],
            "uom_id": kilogram["id"],
            "retail_price": "19.9500",
            "lead_time_days": 7,
            "net_weight_kg": "1.250",
            "gross_weight_kg": "1.500",
            "unit_volume_m3": "0.010",
            "lot_tracked": True,
            "lot_policy": "FIFO",
        },
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["description"] == "Updated"
    assert body["category_id"] == new_category["id"]
    assert body["category_code"] == "FAST"
    assert body["category_name"] == "Fast category"
    assert body["type_code"] == "STANDARD"
    assert body["uom_id"] == kilogram["id"]
    assert body["lead_time_days"] == 7
    assert Decimal(body["net_weight_kg"]) == Decimal("1.250")
    assert Decimal(body["gross_weight_kg"]) == Decimal("1.500")
    assert body["lot_policy"] == "FIFO"

    untracked = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"lot_tracked": False, "is_active": False},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert untracked.status_code == 200, untracked.text
    assert untracked.json()["lot_policy"] is None
    assert untracked.json()["is_active"] is False

    zero_lead = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"lead_time_days": 0},
        headers={**idempotency_headers(), "If-Match": '"3"'},
    )
    assert zero_lead.status_code == 422

    service = ProductService(masterdata_session)
    with pytest.raises(NotFoundError):
        service.get(uuid.uuid4())
    with pytest.raises(UnprocessableError):
        service.update(
            actor="test",
            product_id=uuid.UUID(product["id"]),
            lead_time_days=0,
        )


def test_product_unused_duplicate_sku_and_precision(
    admin_client: TestClient,
    masterdata_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uom = create_uom(admin_client)
    first = create_product(admin_client, uom_id=uom["id"], sku="SKU-FIRST")
    second = create_product(admin_client, uom_id=uom["id"], sku="SKU-SECOND")
    category = ensure_product_category(admin_client)
    product_type = ensure_product_type(admin_client)

    duplicate = admin_client.patch(
        f"/api/v1/products/{second['id']}",
        json={"sku": first["sku"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert duplicate.status_code == 409

    too_precise = admin_client.post(
        "/api/v1/products",
        json={
            "sku": "SKU-PRECISE",
            "description": "Too precise",
            "category_id": category["id"],
            "type_id": product_type["id"],
            "uom_id": uom["id"],
            "lead_time_days": 1,
            "net_weight_kg": "1.2345",
        },
        headers=idempotency_headers(),
    )
    assert too_precise.status_code == 422

    service = ProductService(masterdata_session)
    duplicate_sku = first["sku"]
    monkeypatch.setattr(service, "get_by_sku", lambda sku: None)
    with pytest.raises(ConflictError):
        service.create(
            actor="test",
            sku=duplicate_sku,
            description="Duplicate",
            category_id=uuid.UUID(category["id"]),
            type_id=uuid.UUID(product_type["id"]),
            uom_id=uuid.UUID(uom["id"]),
        )


def test_product_list_filter_branches(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    category_a = create_product_category(admin_client, code="A", name="Category A")
    category_b = create_product_category(admin_client, code="B", name="Category B")
    product_type = ensure_product_type(admin_client)
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-ACTIVE",
        category_id=category_a["id"],
        type_id=product_type["id"],
    )
    inactive = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-INACTIVE",
        category_id=category_b["id"],
        type_id=product_type["id"],
    )
    deactivated = admin_client.patch(
        f"/api/v1/products/{inactive['id']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert deactivated.status_code == 200

    active_only = admin_client.get("/api/v1/products", params={"is_active": True})
    assert [item["sku"] for item in active_only.json()["data"]] == ["SKU-ACTIVE"]

    by_category = admin_client.get("/api/v1/products", params={"category": "B"})
    assert [item["sku"] for item in by_category.json()["data"]] == ["SKU-INACTIVE"]

    by_category_id = admin_client.get("/api/v1/products", params={"category_id": category_b["id"]})
    assert [item["sku"] for item in by_category_id.json()["data"]] == ["SKU-INACTIVE"]

    by_type_id = admin_client.get("/api/v1/products", params={"type_id": product_type["id"]})
    assert len(by_type_id.json()["data"]) == 2

    by_uom = admin_client.get("/api/v1/products", params={"uom_id": uom["id"]})
    assert len(by_uom.json()["data"]) == 2

    by_filter = admin_client.get("/api/v1/products", params={"filter": "lot_tracked:false"})
    assert len(by_filter.json()["data"]) == 2

    by_uom_filter = admin_client.get("/api/v1/products", params={"filter": f"uom_id:{uom['id']}"})
    assert len(by_uom_filter.json()["data"]) == 2

    invalid = admin_client.get("/api/v1/products", params={"filter": "uom_id:not-a-uuid"})
    assert invalid.status_code == 422
