"""Post-build catalog amendments (features 04/05, migration 0018).

Covers sales-UoM pairing (O2C-38), product VAT default (R2R-85),
expiry-requires-lot (P2I-29), product barcodes (P2I-37) and item suppliers
with derived default supplier (P2I-36).
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    ensure_product_category,
    ensure_product_type,
    idempotency_headers,
)


def _product_payload(client: TestClient, *, sku: str, uom_id: str) -> dict[str, Any]:
    return {
        "sku": sku,
        "description": f"Product {sku}",
        "category_code": ensure_product_category(client)["code"],
        "type_code": ensure_product_type(client)["code"],
        "uom_id": uom_id,
        "lead_time_days": 1,
    }


def _create_product(client: TestClient, **overrides: Any) -> dict[str, Any]:
    sku = str(overrides.pop("sku"))
    uom_id = str(overrides.pop("uom_id"))
    payload = _product_payload(client, sku=sku, uom_id=uom_id)
    payload.update(overrides)
    response = client.post("/api/v1/products", json=payload, headers=idempotency_headers())
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def test_O2C_38_sales_uom_pair_validation(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    sales_uom = create_uom(admin_client, code="CASE", description="Case of 12", precision=0)

    valid = _create_product(
        admin_client,
        sku="SKU-SALES-UOM",
        uom_id=uom["id"],
        sales_uom_id=sales_uom["id"],
        sales_uom_conversion="12",
    )
    assert valid["sales_uom_id"] == sales_uom["id"]
    assert valid["sales_uom_conversion"] == "12.0000"

    neither = _create_product(admin_client, sku="SKU-NO-SALES-UOM", uom_id=uom["id"])
    assert neither["sales_uom_id"] is None
    assert neither["sales_uom_conversion"] is None

    base = _product_payload(admin_client, sku="SKU-SALES-BAD", uom_id=uom["id"])
    missing_conversion = admin_client.post(
        "/api/v1/products",
        json={**base, "sales_uom_id": sales_uom["id"]},
        headers=idempotency_headers(),
    )
    conversion_without_uom = admin_client.post(
        "/api/v1/products",
        json={**base, "sales_uom_conversion": "12"},
        headers=idempotency_headers(),
    )
    zero_conversion = admin_client.post(
        "/api/v1/products",
        json={**base, "sales_uom_id": sales_uom["id"], "sales_uom_conversion": "0"},
        headers=idempotency_headers(),
    )
    unknown_uom = admin_client.post(
        "/api/v1/products",
        json={
            **base,
            "sales_uom_id": str(uuid.uuid4()),
            "sales_uom_conversion": "12",
        },
        headers=idempotency_headers(),
    )
    assert missing_conversion.status_code == 422
    assert conversion_without_uom.status_code == 422
    assert zero_conversion.status_code == 422
    assert unknown_uom.status_code == 422

    # Partial updates are checked against the resulting pair.
    bad_update = admin_client.patch(
        f"/api/v1/products/{neither['id']}",
        json={"sales_uom_conversion": "12"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert bad_update.status_code == 422
    good_update = admin_client.patch(
        f"/api/v1/products/{neither['id']}",
        json={"sales_uom_id": sales_uom["id"], "sales_uom_conversion": "6"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert good_update.status_code == 200, good_update.text
    assert good_update.json()["sales_uom_conversion"] == "6.0000"


def test_product_expiry_tracking_requires_lot_tracking(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    base = _product_payload(admin_client, sku="SKU-EXPIRY", uom_id=uom["id"])

    refused = admin_client.post(
        "/api/v1/products",
        json={**base, "expiry_tracked": True},
        headers=idempotency_headers(),
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["field"] == "expiry_tracked"

    valid = _create_product(
        admin_client,
        sku="SKU-EXPIRY-OK",
        uom_id=uom["id"],
        lot_tracked=True,
        lot_policy="FEFO",
        expiry_tracked=True,
    )
    assert valid["expiry_tracked"] is True

    # Turning lot tracking off while expiry stays on is rejected on update.
    refused_update = admin_client.patch(
        f"/api/v1/products/{valid['id']}",
        json={"lot_tracked": False, "lot_policy": None},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    # lot_policy None means unchanged in this API, so the lot-policy rule
    # fires first; either way the update must not succeed silently.
    assert refused_update.status_code == 422


def test_product_vat_code_default_roundtrip(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    from app.domains.finance.ledger.service import VatRateService

    vat_code = VatRateService(masterdata_session).create(
        actor="test", code="PROD-VAT", name="Product VAT", category="standard"
    )
    masterdata_session.commit()
    uom = create_uom(admin_client)

    created = _create_product(
        admin_client, sku="SKU-VAT-DEFAULT", uom_id=uom["id"], vat_code_id=str(vat_code.id)
    )
    assert created["vat_code_id"] == str(vat_code.id)

    unknown = admin_client.post(
        "/api/v1/products",
        json={
            **_product_payload(admin_client, sku="SKU-VAT-UNKNOWN", uom_id=uom["id"]),
            "vat_code_id": str(uuid.uuid4()),
        },
        headers=idempotency_headers(),
    )
    assert unknown.status_code == 422
    assert unknown.json()["error"]["details"]["field"] == "vat_code_id"


def _add_barcode(
    client: TestClient, product_id: str, barcode: str, **overrides: Any
) -> dict[str, Any]:
    payload: dict[str, Any] = {"barcode": barcode}
    payload.update(overrides)
    response = client.post(
        f"/api/v1/products/{product_id}/barcodes",
        json=payload,
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def test_P2I_37_barcode_crud_lookup_and_primary(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    case_uom = create_uom(admin_client, code="CASE", description="Case", precision=0)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-BARCODE")

    first = _add_barcode(admin_client, product["id"], "5000000000017", is_primary=True)
    assert first["is_primary"] is True

    duplicate = admin_client.post(
        f"/api/v1/products/{product['id']}/barcodes",
        json={"barcode": "5000000000017"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409

    other_product = create_product(admin_client, uom_id=uom["id"], sku="SKU-BARCODE-2")
    cross_duplicate = admin_client.post(
        f"/api/v1/products/{other_product['id']}/barcodes",
        json={"barcode": "5000000000017"},
        headers=idempotency_headers(),
    )
    assert cross_duplicate.status_code == 409

    # A new primary clears the previous primary for the same product.
    second = _add_barcode(
        admin_client,
        product["id"],
        "5000000000024",
        uom_id=case_uom["id"],
        is_primary=True,
    )
    assert second["is_primary"] is True
    listed = admin_client.get(f"/api/v1/products/{product['id']}/barcodes")
    assert listed.status_code == 200, listed.text
    rows = {row["barcode"]: row for row in listed.json()["data"]}
    assert rows["5000000000017"]["is_primary"] is False
    assert rows["5000000000024"]["is_primary"] is True
    assert rows["5000000000024"]["uom_id"] == case_uom["id"]

    lookup = admin_client.get("/api/v1/products/by-barcode", params={"barcode": "5000000000024"})
    assert lookup.status_code == 200, lookup.text
    assert lookup.json()["product_id"] == product["id"]
    assert lookup.json()["sku"] == "SKU-BARCODE"
    assert lookup.json()["barcode_uom_id"] == case_uom["id"]

    scoped_miss = admin_client.get(
        "/api/v1/products/by-barcode",
        params={"barcode": "5000000000017", "uom_id": case_uom["id"]},
    )
    assert scoped_miss.status_code == 404

    missing = admin_client.get("/api/v1/products/by-barcode", params={"barcode": "0000000000000"})
    assert missing.status_code == 404

    deleted = admin_client.delete(
        f"/api/v1/products/{product['id']}/barcodes/{second['id']}",
        headers=idempotency_headers(),
    )
    assert deleted.status_code == 204
    gone = admin_client.get("/api/v1/products/by-barcode", params={"barcode": "5000000000024"})
    assert gone.status_code == 404

    # Hard delete frees the barcode for reuse (identifier link row).
    _add_barcode(admin_client, product["id"], "5000000000024")


def test_P2I_36_item_supplier_default_exclusivity_and_derived_default(
    admin_client: TestClient,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-ITEM-SUPPLIER")
    first_supplier = create_supplier(admin_client, code="SUP-ITEM-1")
    second_supplier = create_supplier(admin_client, code="SUP-ITEM-2")

    assert product["default_supplier_id"] is None

    first_link = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={
            "supplier_id": first_supplier["id"],
            "lead_time_days": 5,
            "unit_cost": "2.5000",
            "moq": "10",
            "order_multiple": "5",
            "is_default": True,
        },
        headers=idempotency_headers(),
    )
    assert first_link.status_code == 201, first_link.text

    detail = admin_client.get(f"/api/v1/products/{product['id']}")
    assert detail.json()["default_supplier_id"] == first_supplier["id"]

    duplicate_pair = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={"supplier_id": first_supplier["id"]},
        headers=idempotency_headers(),
    )
    assert duplicate_pair.status_code == 409

    second_link = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={"supplier_id": second_supplier["id"], "is_default": True},
        headers=idempotency_headers(),
    )
    assert second_link.status_code == 201, second_link.text

    listed = admin_client.get(f"/api/v1/products/{product['id']}/suppliers")
    rows = {row["supplier_id"]: row for row in listed.json()["data"]}
    assert rows[first_supplier["id"]]["is_default"] is False
    assert rows[second_supplier["id"]]["is_default"] is True

    detail = admin_client.get(f"/api/v1/products/{product['id']}")
    assert detail.json()["default_supplier_id"] == second_supplier["id"]

    # Negative lead time / cost and a zero order multiple are rejected.
    third_supplier = create_supplier(admin_client, code="SUP-ITEM-3")
    for payload in (
        {"supplier_id": third_supplier["id"], "lead_time_days": -1},
        {"supplier_id": third_supplier["id"], "unit_cost": "-1"},
        {"supplier_id": third_supplier["id"], "order_multiple": "0"},
    ):
        refused = admin_client.post(
            f"/api/v1/products/{product['id']}/suppliers",
            json=payload,
            headers=idempotency_headers(),
        )
        assert refused.status_code == 422, payload

    # Deactivating the default link clears the derived default.
    deactivated = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers/{second_link.json()['id']}/deactivate",
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False
    assert deactivated.json()["is_default"] is False

    detail = admin_client.get(f"/api/v1/products/{product['id']}")
    assert detail.json()["default_supplier_id"] is None


def test_P2I_36_item_supplier_update_and_barcode_validation(
    admin_client: TestClient,
) -> None:
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-ITEM-PATCH")
    supplier = create_supplier(admin_client, code="SUP-ITEM-PATCH")
    link = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={"supplier_id": supplier["id"], "unit_cost": "1.0000"},
        headers=idempotency_headers(),
    )
    assert link.status_code == 201, link.text

    updated = admin_client.patch(
        f"/api/v1/products/{product['id']}/suppliers/{link.json()['id']}",
        json={"unit_cost": "1.2500", "lead_time_days": 3, "is_default": True},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["unit_cost"] == "1.2500"
    assert updated.json()["is_default"] is True

    detail = admin_client.get(f"/api/v1/products/{product['id']}")
    assert detail.json()["default_supplier_id"] == supplier["id"]

    again = admin_client.patch(
        f"/api/v1/products/{product['id']}/suppliers/{link.json()['id']}",
        json={"unit_cost": "9"},
        headers={**idempotency_headers(), "If-Match": '"2"'},
    )
    assert again.status_code == 200, again.text
    missing = admin_client.patch(
        f"/api/v1/products/{product['id']}/suppliers/{uuid.uuid4()}",
        json={"unit_cost": "9"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert missing.status_code == 404

    blank = admin_client.post(
        f"/api/v1/products/{product['id']}/barcodes",
        json={"barcode": "   "},
        headers=idempotency_headers(),
    )
    assert blank.status_code == 422
    unknown_uom = admin_client.post(
        f"/api/v1/products/{product['id']}/barcodes",
        json={"barcode": "5000000000099", "uom_id": str(uuid.uuid4())},
        headers=idempotency_headers(),
    )
    assert unknown_uom.status_code == 422
    unknown_product = admin_client.post(
        f"/api/v1/products/{uuid.uuid4()}/barcodes",
        json={"barcode": "5000000000099"},
        headers=idempotency_headers(),
    )
    assert unknown_product.status_code == 404


def test_product_partial_patch_description_only(admin_client: TestClient) -> None:
    """Partial PATCH audit: a description-only body updates just that field."""
    uom = create_uom(admin_client)
    product = create_product(admin_client, uom_id=uom["id"], sku="SKU-PARTIAL")

    updated = admin_client.patch(
        f"/api/v1/products/{product['id']}",
        json={"description": "Renamed product"},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["description"] == "Renamed product"
    assert body["sku"] == product["sku"]
    assert body["uom_id"] == product["uom_id"]
    assert body["version"] == 2
