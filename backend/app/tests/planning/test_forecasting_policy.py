"""Feature 18 chunk 1: reorder-policy storage and write path (P2I-03..05)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)

PASSWORD = "password-123456"


def _decimal(value: Any) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def _link(client: TestClient, *, product_id: str, warehouse_id: str) -> dict[str, Any]:
    response = client.post(
        "/api/v1/product-warehouses",
        json={"product_id": product_id, "warehouse_id": warehouse_id},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch_policy(
    client: TestClient, *, link_id: str, version: int, payload: dict[str, Any]
) -> Any:
    return client.patch(
        f"/api/v1/planning/policies/{link_id}",
        json=payload,
        headers={**idempotency_headers(), "If-Match": f'"{version}"'},
    )


def _patch_ok(
    client: TestClient, *, link_id: str, version: int, payload: dict[str, Any]
) -> dict[str, Any]:
    response = _patch_policy(client, link_id=link_id, version=version, payload=payload)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _error_field(response: Any) -> str:
    return str(response.json()["error"]["details"]["field"])


def _product_and_warehouse(
    client: TestClient, *, uom_id: str, sku: str, code: str, lead_time_days: int = 3
) -> tuple[dict[str, Any], dict[str, Any]]:
    product = create_product(client, uom_id=uom_id, sku=sku, lead_time_days=lead_time_days)
    warehouse = create_warehouse(client, code=code)
    return product, warehouse


def test_P2I_03_reorder_policy_is_per_product_and_warehouse(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)
    product_a, warehouse_a = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-A", code="WH-P2I03-A", lead_time_days=7
    )
    supplier = create_supplier(admin_client, code="SUP-P2I03-A")
    item_supplier = admin_client.post(
        f"/api/v1/products/{product_a['id']}/suppliers",
        json={
            "supplier_id": supplier["id"],
            "lead_time_days": 9,
            "moq": "12",
            "order_multiple": "6",
            "is_default": True,
        },
        headers=idempotency_headers(),
    )
    assert item_supplier.status_code == 201, item_supplier.text

    link_a = _link(admin_client, product_id=product_a["id"], warehouse_id=warehouse_a["id"])
    # Pre-fill from the active default item_supplier row (P2I-36).
    assert link_a["lead_time_days"] == 9
    assert _decimal(link_a["moq"]) == Decimal("12")
    assert _decimal(link_a["order_multiple"]) == Decimal("6")
    assert link_a["reorder_point"] is None
    assert _decimal(link_a["safety_stock"]) == Decimal("0")
    assert link_a["planning_method"] == "MANUAL"

    # Per-field fallbacks: a default row with null planning fields falls
    # back to the product lead time, MOQ 0 and a null order multiple.
    product_b, warehouse_b = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-B", code="WH-P2I03-B", lead_time_days=4
    )
    supplier_b = create_supplier(admin_client, code="SUP-P2I03-B")
    default_b = admin_client.post(
        f"/api/v1/products/{product_b['id']}/suppliers",
        json={"supplier_id": supplier_b["id"], "is_default": True},
        headers=idempotency_headers(),
    )
    assert default_b.status_code == 201, default_b.text
    link_b = _link(admin_client, product_id=product_b["id"], warehouse_id=warehouse_b["id"])
    assert link_b["lead_time_days"] == 4
    assert _decimal(link_b["moq"]) == Decimal("0")
    assert link_b["order_multiple"] is None

    # No supplier row at all: the same product/row fallbacks apply.
    product_c, warehouse_c = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-C", code="WH-P2I03-C", lead_time_days=5
    )
    link_c = _link(admin_client, product_id=product_c["id"], warehouse_id=warehouse_c["id"])
    assert link_c["lead_time_days"] == 5
    assert _decimal(link_c["moq"]) == Decimal("0")
    assert link_c["order_multiple"] is None

    updated = _patch_ok(
        admin_client,
        link_id=link_a["id"],
        version=link_a["version"],
        payload={
            "reorder_point": "20",
            "safety_stock": "5",
            "moq": "24",
            "order_multiple": "8",
            "lead_time_days": 11,
            "planning_method": "MANUAL",
        },
    )
    assert _decimal(updated["reorder_point"]) == Decimal("20")
    assert _decimal(updated["safety_stock"]) == Decimal("5")
    assert _decimal(updated["moq"]) == Decimal("24")
    assert _decimal(updated["order_multiple"]) == Decimal("8")
    assert updated["lead_time_days"] == 11
    assert updated["planning_method"] == "MANUAL"
    assert updated["version"] == link_a["version"] + 1

    fetched = admin_client.get(f"/api/v1/planning/policies/{link_a['id']}")
    assert fetched.status_code == 200, fetched.text
    assert _decimal(fetched.json()["reorder_point"]) == Decimal("20")
    assert fetched.json()["lead_time_days"] == 11

    listed = admin_client.get("/api/v1/planning/policies", params={"product_id": product_a["id"]})
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()["data"]] == [link_a["id"]]

    # The additive columns ride on the existing product-warehouse view too.
    warehouse_view = admin_client.get(
        "/api/v1/product-warehouses", params={"product_id": product_a["id"]}
    )
    assert warehouse_view.status_code == 200, warehouse_view.text
    row = warehouse_view.json()["data"][0]
    assert _decimal(row["reorder_point"]) == Decimal("20")
    assert _decimal(row["safety_stock"]) == Decimal("5")
    assert _decimal(row["moq"]) == Decimal("24")
    assert _decimal(row["order_multiple"]) == Decimal("8")
    assert row["lead_time_days"] == 11
    assert row["planning_method"] == "MANUAL"


def test_P2I_05_safety_stock_above_manual_reorder_point_is_rejected(
    admin_client: TestClient,
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I05", code="WH-P2I05"
    )
    link = _link(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])

    refused = _patch_policy(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"reorder_point": "10", "safety_stock": "11"},
    )
    assert refused.status_code == 422, refused.text
    assert _error_field(refused) == "safety_stock"

    saved = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"reorder_point": "10", "safety_stock": "5"},
    )

    # Raising safety stock alone past the stored reorder point also fails.
    refused_again = _patch_policy(
        admin_client,
        link_id=link["id"],
        version=saved["version"],
        payload={"safety_stock": "11"},
    )
    assert refused_again.status_code == 422, refused_again.text
    assert _error_field(refused_again) == "safety_stock"

    fetched = admin_client.get(f"/api/v1/planning/policies/{link['id']}")
    assert fetched.json()["version"] == saved["version"]
    assert _decimal(fetched.json()["safety_stock"]) == Decimal("5")


def test_P2I_04_modes_do_not_mix_silently(
    admin_client: TestClient, masterdata_session: Session
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I04", code="WH-P2I04"
    )
    link = _link(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])

    manual = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"reorder_point": "20", "safety_stock": "5"},
    )
    assert manual["planning_method"] == "MANUAL"

    calculated = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=manual["version"],
        payload={"planning_method": "CALCULATED"},
    )
    assert calculated["planning_method"] == "CALCULATED"
    assert calculated["reorder_point"] is None

    # Switching back to MANUAL without a reorder point is rejected: the
    # stored CALCULATED row has none, and modes do not mix silently.
    refused = _patch_policy(
        admin_client,
        link_id=link["id"],
        version=calculated["version"],
        payload={"planning_method": "MANUAL"},
    )
    assert refused.status_code == 422, refused.text
    assert _error_field(refused) == "reorder_point"

    manual_again = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=calculated["version"],
        payload={"planning_method": "MANUAL", "reorder_point": "30"},
    )
    assert manual_again["planning_method"] == "MANUAL"
    assert _decimal(manual_again["reorder_point"]) == Decimal("30")
    assert _decimal(manual_again["effective_reorder_point"]) == Decimal("30")
    assert manual_again["rop_flags"] == []

    # CALCULATED with a lead time but no forecast: effective is null and
    # flagged NO_FORECAST (never silently mixed with the old manual point).
    calculated_again = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=manual_again["version"],
        payload={"planning_method": "CALCULATED"},
    )
    assert calculated_again["effective_reorder_point"] is None
    assert calculated_again["rop_flags"] == ["NO_FORECAST"]

    # CALCULATED without a lead time is flagged NO_LEAD_TIME instead.
    no_lead = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=calculated_again["version"],
        payload={"lead_time_days": None},
    )
    assert no_lead["effective_reorder_point"] is None
    assert no_lead["rop_flags"] == ["NO_LEAD_TIME"]

    rows = masterdata_session.execute(
        text(
            "SELECT before_values, after_values FROM audit_event "
            "WHERE action = 'planning.policy_updated' AND entity_id = :entity_id"
        ),
        {"entity_id": link["id"]},
    ).all()
    assert any(
        (row.before_values or {}).get("planning_method") == "CALCULATED"
        and (row.after_values or {}).get("planning_method") == "MANUAL"
        for row in rows
    )


def test_manual_policy_without_reorder_point_saves_and_is_flagged_incomplete(
    admin_client: TestClient,
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I04-INC", code="WH-P2I04-INC"
    )
    link = _link(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])

    fetched = admin_client.get(f"/api/v1/planning/policies/{link['id']}")
    assert fetched.json()["is_incomplete"] is True

    saved = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"safety_stock": "5"},
    )
    assert saved["reorder_point"] is None
    assert saved["is_incomplete"] is True

    completed = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=saved["version"],
        payload={"reorder_point": "10"},
    )
    assert completed["is_incomplete"] is False


def test_planning_quantities_respect_product_uom_precision(admin_client: TestClient) -> None:
    uom = create_uom(admin_client)  # EA, precision 0
    product, warehouse = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-PREC", code="WH-P2I03-PREC"
    )
    link = _link(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])

    refused_multiple = _patch_policy(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"order_multiple": "0.5"},
    )
    assert refused_multiple.status_code == 422, refused_multiple.text
    assert _error_field(refused_multiple) == "order_multiple"

    refused_safety = _patch_policy(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"safety_stock": "1.5"},
    )
    assert refused_safety.status_code == 422, refused_safety.text
    assert _error_field(refused_safety) == "safety_stock"

    saved = _patch_ok(
        admin_client,
        link_id=link["id"],
        version=link["version"],
        payload={"order_multiple": "2"},
    )
    assert _decimal(saved["order_multiple"]) == Decimal("2")


def test_policy_patch_requires_planning_policy_edit_scope(
    admin_client: TestClient,
    masterdata_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
) -> None:
    uom = create_uom(admin_client)
    product, warehouse = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-PERM", code="WH-P2I03-PERM"
    )
    link = _link(admin_client, product_id=product["id"], warehouse_id=warehouse["id"])
    product_b, warehouse_b = _product_and_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-P2I03-PERM2", code="WH-P2I03-PERM2"
    )

    def sign_out() -> None:
        assert masterdata_client.post("/api/v1/auth/sign-out").status_code == 204

    # The old product edit scope alone does not unlock the policy PATCH.
    sign_out()
    catalog_only = create_user(
        masterdata_session,
        login="catalog-only",
        password=PASSWORD,
        permission_codes=["catalog:product:edit"],
    )
    sign_in(masterdata_client, platform_engine, catalog_only.login, PASSWORD)
    denied = _patch_policy(
        masterdata_client,
        link_id=link["id"],
        version=link["version"],
        payload={"safety_stock": "1"},
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["error"]["details"]["required_scope"] == "planning:policy:edit"

    # ...but creating the product/warehouse link still works under it.
    created = masterdata_client.post(
        "/api/v1/product-warehouses",
        json={"product_id": product_b["id"], "warehouse_id": warehouse_b["id"]},
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text

    # View scope reads but does not write.
    sign_out()
    viewer = create_user(
        masterdata_session,
        login="policy-viewer",
        password=PASSWORD,
        permission_codes=["planning:policy:view"],
    )
    sign_in(masterdata_client, platform_engine, viewer.login, PASSWORD)
    readable = masterdata_client.get(f"/api/v1/planning/policies/{link['id']}")
    assert readable.status_code == 200, readable.text
    denied_write = _patch_policy(
        masterdata_client,
        link_id=link["id"],
        version=link["version"],
        payload={"safety_stock": "1"},
    )
    assert denied_write.status_code == 403, denied_write.text

    # The edit scope on its own is sufficient.
    sign_out()
    editor = create_user(
        masterdata_session,
        login="policy-editor",
        password=PASSWORD,
        permission_codes=["planning:policy:edit"],
    )
    sign_in(masterdata_client, platform_engine, editor.login, PASSWORD)
    saved = _patch_ok(
        masterdata_client,
        link_id=link["id"],
        version=link["version"],
        payload={"safety_stock": "1"},
    )
    assert _decimal(saved["safety_stock"]) == Decimal("1")
    sign_out()
