"""Product category/type masters and the three-decimal weight contract (P2I-35)."""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.catalog.service import ProductService
from app.tests.masterdata_helpers import (
    create_product,
    create_product_category,
    create_product_type,
    create_uom,
    idempotency_headers,
)


def test_product_requires_an_active_category_and_type(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    category = create_product_category(admin_client, code="ACT", name="Active category")
    product_type = create_product_type(admin_client, code="ACTTYPE", name="Active type")
    base = {
        "sku": "SKU-ACTIVE-MASTERS",
        "description": "Active masters",
        "category_code": category["code"],
        "type_code": product_type["code"],
        "uom_id": uom["id"],
        "lead_time_days": 1,
    }

    missing = admin_client.post(
        "/api/v1/products",
        json={"sku": "SKU-MISSING", "description": "Missing", "uom_id": uom["id"]},
        headers=idempotency_headers(),
    )
    assert missing.status_code == 422

    active_category = create_product_category(admin_client, code="LIVE", name="Live category")
    active_type = create_product_type(admin_client, code="LIVETYPE", name="Live type")

    for master, path in ((category, "product-categories"), (product_type, "product-types")):
        deactivated = admin_client.patch(
            f"/api/v1/{path}/{master['code']}",
            json={"is_active": False},
            headers={**idempotency_headers(), "If-Match": '"1"'},
        )
        assert deactivated.status_code == 200, deactivated.text

    inactive_category = admin_client.post(
        "/api/v1/products",
        json={**base, "sku": "SKU-INACTIVE-CATEGORY"},
        headers=idempotency_headers(),
    )
    inactive_type = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-INACTIVE-TYPE",
            "category_code": active_category["code"],
        },
        headers=idempotency_headers(),
    )
    assert inactive_category.status_code == 422
    assert inactive_category.json()["error"]["details"]["field"] == "category_code"
    assert inactive_type.status_code == 422
    assert inactive_type.json()["error"]["details"]["field"] == "type_code"

    created = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-ACTIVE-MASTERS",
        category_code=active_category["code"],
        type_code=active_type["code"],
    )
    assert created["category_code"] == "LIVE"
    assert created["type_code"] == "LIVETYPE"

    other_type = create_product_type(admin_client, code="OTHERTYPE", name="Other type")
    other = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-OTHER-MASTERS",
        category_code=active_category["code"],
        type_code=other_type["code"],
    )
    assign_inactive_category = admin_client.patch(
        f"/api/v1/products/{other['id']}",
        json={"category_code": category["code"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assign_inactive_type = admin_client.patch(
        f"/api/v1/products/{other['id']}",
        json={"type_code": product_type["code"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert assign_inactive_category.status_code == 422
    assert assign_inactive_category.json()["error"]["details"]["field"] == "category_code"
    assert assign_inactive_type.status_code == 422
    assert assign_inactive_type.json()["error"]["details"]["field"] == "type_code"

    admin_client.patch(
        f"/api/v1/product-types/{active_type['code']}",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    reassigned = admin_client.patch(
        f"/api/v1/products/{created['id']}",
        json={"type_code": active_type["code"]},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert reassigned.status_code == 200, reassigned.text


def test_product_category_and_type_codes_and_names_are_unique(admin_client: TestClient) -> None:
    create_product_category(admin_client, code="CHM", name="Chemicals")
    duplicate_code = admin_client.post(
        "/api/v1/product-categories",
        json={"code": "chm", "name": "Chemicals again"},
        headers=idempotency_headers(),
    )
    duplicate_name = admin_client.post(
        "/api/v1/product-categories",
        json={"code": "CHX", "name": "Chemicals"},
        headers=idempotency_headers(),
    )
    assert duplicate_code.status_code == 409
    assert duplicate_code.json()["error"]["details"]["field"] == "code"
    assert duplicate_name.status_code == 409
    assert duplicate_name.json()["error"]["details"]["field"] == "name"

    create_product_type(admin_client, code="STANDARD", name="Standard")
    duplicate_type_code = admin_client.post(
        "/api/v1/product-types",
        json={"code": "standard", "name": "Standard again"},
        headers=idempotency_headers(),
    )
    duplicate_type_name = admin_client.post(
        "/api/v1/product-types",
        json={"code": "STDX", "name": "Standard"},
        headers=idempotency_headers(),
    )
    assert duplicate_type_code.status_code == 409
    assert duplicate_type_code.json()["error"]["details"]["field"] == "code"
    assert duplicate_type_name.status_code == 409
    assert duplicate_type_name.json()["error"]["details"]["field"] == "name"


def test_product_master_codes_are_immutable_after_use(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    category = create_product_category(admin_client, code="ORIG", name="Original category")
    product_type = create_product_type(admin_client, code="ORIGTYPE", name="Original type")
    product = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-MASTER-CODE",
        category_code=category["code"],
        type_code=product_type["code"],
    )
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-MASTER-CODE-2",
        category_code=category["code"],
        type_code=product_type["code"],
    )

    refused_category = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"code": "NEW"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    refused_type = admin_client.patch(
        f"/api/v1/product-types/{product_type['code']}",
        json={"code": "NEWTYPE"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert refused_category.status_code == 409
    assert "immutable" in refused_category.json()["error"]["message"].lower()
    assert refused_type.status_code == 409
    assert "immutable" in refused_type.json()["error"]["message"].lower()

    renamed = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"name": "Renamed category"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    retyped = admin_client.patch(
        f"/api/v1/product-types/{product_type['code']}",
        json={"name": "Renamed type"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["code"] == "ORIG"
    assert retyped.status_code == 200, retyped.text
    assert retyped.json()["code"] == "ORIGTYPE"

    unused = create_product_category(admin_client, code="UNUSED", name="Unused category")
    renamed_code = admin_client.patch(
        f"/api/v1/product-categories/{unused['code']}",
        json={"code": "USED"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert renamed_code.status_code == 200, renamed_code.text
    assert renamed_code.json()["code"] == "USED"
    assert product["category_code"] == "ORIG"


def test_referenced_product_masters_are_deactivated_not_deleted(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    category = create_product_category(admin_client, code="REF", name="Referenced category")
    product_type = create_product_type(admin_client, code="REFTYPE", name="Referenced type")
    create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-REFERENCED-MASTERS",
        category_code=category["code"],
        type_code=product_type["code"],
    )

    for master, path in ((category, "product-categories"), (product_type, "product-types")):
        deleted = admin_client.delete(f"/api/v1/{path}/{master['code']}")
        assert deleted.status_code == 405
        deactivated = admin_client.patch(
            f"/api/v1/{path}/{master['code']}",
            json={"is_active": False},
            headers={**idempotency_headers(), "If-Match": '"1"'},
        )
        assert deactivated.status_code == 200, deactivated.text
        detail = admin_client.get(f"/api/v1/{path}/{master['code']}")
        assert detail.status_code == 200
        assert detail.json()["is_active"] is False


def test_P2I_35_weights_and_volume_are_stored_to_three_places(
    admin_client: TestClient,
    masterdata_session: Session,
) -> None:
    uom = create_uom(admin_client)
    category = create_product_category(admin_client, code="WEIGHT", name="Weight category")
    product_type = create_product_type(admin_client, code="WEIGHTTYPE", name="Weight type")
    base = {
        "description": "Measured",
        "category_code": category["code"],
        "type_code": product_type["code"],
        "uom_id": uom["id"],
        "lead_time_days": 1,
    }

    stored = create_product(
        admin_client,
        uom_id=uom["id"],
        sku="SKU-MEASURED",
        category_code=category["code"],
        type_code=product_type["code"],
        net_weight_kg="1.234",
        gross_weight_kg="1.235",
        unit_volume_m3="0.123",
    )
    assert Decimal(stored["net_weight_kg"]) == Decimal("1.234")
    assert Decimal(stored["gross_weight_kg"]) == Decimal("1.235")
    assert Decimal(stored["unit_volume_m3"]) == Decimal("0.123")

    four_places = admin_client.post(
        "/api/v1/products",
        json={**base, "sku": "SKU-FOUR-PLACES", "net_weight_kg": "1.2345"},
        headers=idempotency_headers(),
    )
    gross_below_net = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sku": "SKU-GROSS-BELOW",
            "net_weight_kg": "2.000",
            "gross_weight_kg": "1.999",
        },
        headers=idempotency_headers(),
    )
    assert four_places.status_code == 422
    assert gross_below_net.status_code == 422
    assert gross_below_net.json()["error"]["details"]["field"] == "gross_weight_kg"

    update_below = admin_client.patch(
        f"/api/v1/products/{stored['id']}",
        json={"gross_weight_kg": "1.000"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert update_below.status_code == 422

    updated = admin_client.patch(
        f"/api/v1/products/{stored['id']}",
        json={"net_weight_kg": "1.000", "gross_weight_kg": "1.100"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert Decimal(updated.json()["net_weight_kg"]) == Decimal("1.000")
    assert Decimal(updated.json()["gross_weight_kg"]) == Decimal("1.100")

    service = ProductService(masterdata_session)
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            sku="SKU-SERVICE-FOUR-PLACES",
            description="Service four places",
            category_code=category["code"],
            type_code=product_type["code"],
            uom_id=uuid.UUID(uom["id"]),
            net_weight_kg=Decimal("1.2345"),
        )
    with pytest.raises(UnprocessableError):
        service.create(
            actor="test",
            sku="SKU-SERVICE-GROSS",
            description="Service gross below net",
            category_code=category["code"],
            type_code=product_type["code"],
            uom_id=uuid.UUID(uom["id"]),
            net_weight_kg=Decimal("2.000"),
            gross_weight_kg=Decimal("1.999"),
        )


def test_product_master_etag_and_idempotent_update(admin_client: TestClient) -> None:
    category = create_product_category(admin_client, code="ETAG", name="ETag category")
    product_type = create_product_type(admin_client, code="ETAGTYPE", name="ETag type")

    detail = admin_client.get(f"/api/v1/product-categories/{category['code']}")
    assert detail.headers["ETag"] == '"1"'
    detail = admin_client.get(f"/api/v1/product-types/{product_type['code']}")
    assert detail.headers["ETag"] == '"1"'

    key = str(uuid.uuid4())
    headers = {"Idempotency-Key": key, "If-Match": '"1"'}
    first = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"description": "Replayed"},
        headers=headers,
    )
    replay = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"description": "Replayed"},
        headers=headers,
    )
    assert first.status_code == 200, first.text
    assert first.headers["ETag"] == '"2"'
    assert replay.status_code == 200
    assert replay.json() == first.json()

    stale = admin_client.patch(
        f"/api/v1/product-categories/{category['code']}",
        json={"description": "Stale"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert stale.status_code == 409

    type_key = str(uuid.uuid4())
    type_headers = {"Idempotency-Key": type_key}
    first_type = admin_client.post(
        "/api/v1/product-types",
        json={"code": "IDEM", "name": "Idempotent type"},
        headers=type_headers,
    )
    replay_type = admin_client.post(
        "/api/v1/product-types",
        json={"code": "IDEM", "name": "Idempotent type"},
        headers=type_headers,
    )
    assert first_type.status_code == 201, first_type.text
    assert replay_type.status_code == 201
    assert replay_type.json() == first_type.json()


def test_product_master_list_filters(admin_client: TestClient) -> None:
    create_product_category(
        admin_client,
        code="CHM",
        name="Chemicals",
        description="Adhesives, lubricants, cleaners",
    )
    create_product_category(admin_client, code="ELC", name="Electrical")
    create_product_type(
        admin_client,
        code="TEMPCTRL",
        name="Temperature Controlled",
        requires_refrigeration=True,
    )

    searched = admin_client.get("/api/v1/product-categories", params={"search": "chem"})
    assert [item["code"] for item in searched.json()["data"]] == ["CHM"]

    by_name = admin_client.get("/api/v1/product-categories", params={"filter": "name:Electrical"})
    assert [item["code"] for item in by_name.json()["data"]] == ["ELC"]

    sorted_categories = admin_client.get("/api/v1/product-categories", params={"sort": "-code"})
    assert [item["code"] for item in sorted_categories.json()["data"]] == ["ELC", "CHM"]

    refrigerated = admin_client.get(
        "/api/v1/product-types", params={"filter": "requires_refrigeration:true"}
    )
    assert [item["code"] for item in refrigerated.json()["data"]] == ["TEMPCTRL"]

    active = admin_client.get("/api/v1/product-types", params={"is_active": True})
    assert len(active.json()["data"]) == 1
