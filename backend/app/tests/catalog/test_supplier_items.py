"""Supplier items: one record for what differs by supplier (feature 41, slice 1)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.orm import Session

from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_product,
    create_supplier,
    create_uom,
    idempotency_headers,
)

URL = "/api/v1/supplier-items"
PASSWORD = "password-123456"
PRICE_PERMISSION = "catalog:supplier-price:edit"
_BACKEND_DIR = Path(__file__).resolve().parents[3]


@pytest.fixture()
def product(admin_client: TestClient) -> dict[str, Any]:
    return create_product(admin_client, uom_id=create_uom(admin_client)["id"], sku="SKU-ONE")


@pytest.fixture()
def supplier(admin_client: TestClient) -> dict[str, Any]:
    return create_supplier(admin_client, code="SUP-ONE")


def _create(client: TestClient, product: Any, supplier: Any, **fields: Any) -> Any:
    body = {"product_id": product["id"], "supplier_id": supplier["id"], **fields}
    return client.post(URL, json=body, headers=idempotency_headers())


def _patch(client: TestClient, item: dict[str, Any], **fields: Any) -> Any:
    version = client.get(f"{URL}/{item['id']}").json()["version"]
    headers = {**idempotency_headers(), "If-Match": f'"{version}"'}
    return client.patch(f"{URL}/{item['id']}", json=fields, headers=headers)


def test_P2I_36_one_supplier_item_per_supplier_and_product(
    admin_client: TestClient, product: dict[str, Any], supplier: dict[str, Any]
) -> None:
    created = _create(admin_client, product, supplier, supplier_part_number="  AB-1  ")
    assert created.status_code == 201, created.text
    item = created.json()
    assert item["supplier_part_number"] == "AB-1"
    assert item["currency_code"] == "GBP"
    assert (item["product_sku"], item["supplier_code"]) == ("SKU-ONE", "SUP-ONE")

    assert _create(admin_client, product, supplier).status_code == 409
    # The product's own list is the same record, not a second one.
    nested = admin_client.get(f"/api/v1/products/{product['id']}/suppliers").json()["data"]
    assert [(row["id"], row["supplier_part_number"]) for row in nested] == [(item["id"], "AB-1")]
    duplicate = admin_client.post(
        f"/api/v1/products/{product['id']}/suppliers",
        json={"supplier_id": supplier["id"]},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409


def test_SIT_01_supplier_items_are_found_by_supplier_product_and_part_number(
    admin_client: TestClient, product: dict[str, Any], supplier: dict[str, Any]
) -> None:
    second = create_product(admin_client, uom_id=product["uom_id"], sku="SKU-TWO")
    other = create_supplier(admin_client, code="SUP-TWO")
    _create(admin_client, product, supplier, supplier_part_number="100%-A")
    _create(admin_client, second, supplier, supplier_part_number="1000-B", is_active=False)
    _create(admin_client, product, other)

    def found(**params: Any) -> list[tuple[str, str]]:
        response = admin_client.get(URL, params=params)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["pagination"]["total"] >= len(body["data"])
        return [(row["supplier_code"], row["product_sku"]) for row in body["data"]]

    assert found() == [("SUP-ONE", "SKU-ONE"), ("SUP-ONE", "SKU-TWO"), ("SUP-TWO", "SKU-ONE")]
    assert found(supplier_id=supplier["id"]) == [("SUP-ONE", "SKU-ONE"), ("SUP-ONE", "SKU-TWO")]
    assert found(product_id=second["id"]) == [("SUP-ONE", "SKU-TWO")]
    assert found(search="1000-b") == [("SUP-ONE", "SKU-TWO")]
    # A percent sign is part of the number, not a wildcard.
    assert found(search="100%") == [("SUP-ONE", "SKU-ONE")]
    assert found(search="sup-two") == [("SUP-TWO", "SKU-ONE")]
    assert found(is_active=False) == [("SUP-ONE", "SKU-TWO")]
    assert found(sort="-product_sku", page_size=1) == [("SUP-ONE", "SKU-TWO")]


def test_SIT_01_a_repeated_part_number_is_allowed_and_reported(
    admin_client: TestClient, product: dict[str, Any], supplier: dict[str, Any]
) -> None:
    second = create_product(admin_client, uom_id=product["uom_id"], sku="SKU-TWO")
    other = create_supplier(admin_client, code="SUP-TWO")
    first = _create(admin_client, product, supplier, supplier_part_number="AB-1").json()
    assert first["repeated_part_number_skus"] == []
    # Another supplier's number is unrelated.
    unrelated = _create(admin_client, second, other, supplier_part_number="AB-1")
    assert unrelated.json()["repeated_part_number_skus"] == []
    repeated = _create(admin_client, second, supplier, supplier_part_number="ab-1")
    assert repeated.status_code == 201, repeated.text
    assert repeated.json()["repeated_part_number_skus"] == ["SKU-ONE"]
    assert admin_client.get(f"{URL}/{first['id']}").json()["repeated_part_number_skus"] == [
        "SKU-TWO"
    ]


def test_SIT_02_blank_fields_can_be_cleared(
    admin_client: TestClient,
    masterdata_session: Session,
    product: dict[str, Any],
    supplier: dict[str, Any],
) -> None:
    values = {
        "supplier_part_number": "AB-1",
        "unit_cost": "0.0000",
        "lead_time_days": 5,
        "moq": "10.0000",
        "order_multiple": "5.0000",
    }
    item = _create(admin_client, product, supplier, **values).json()
    # Zero is a value of its own, and a field left out is unchanged.
    assert {name: item[name] for name in values} == values
    kept = _patch(admin_client, item, is_default=True).json()
    assert {name: kept[name] for name in values} == values

    cleared = _patch(admin_client, item, **dict.fromkeys(values))
    assert cleared.status_code == 200, cleared.text
    assert {cleared.json()[name] for name in values} == {None}
    assert cleared.json()["is_default"] is True

    audited = masterdata_session.execute(
        select(AuditEvent.before_values, AuditEvent.after_values)
        .where(AuditEvent.entity_id == item["id"])
        .order_by(AuditEvent.id.desc())
        .limit(1)
    ).one()
    assert audited.before_values["supplier_part_number"] == "AB-1"
    assert audited.after_values["supplier_part_number"] is None


def test_P2I_36_an_inactive_supplier_item_cannot_be_the_default(
    admin_client: TestClient, product: dict[str, Any], supplier: dict[str, Any]
) -> None:
    refused = _create(admin_client, product, supplier, is_active=False, is_default=True)
    assert refused.status_code == 422, refused.text
    item = _create(admin_client, product, supplier, is_default=True).json()
    retired = _patch(admin_client, item, is_active=False).json()
    assert retired["is_default"] is False
    assert _patch(admin_client, item, is_default=True).status_code == 422


def test_SIT_07_agreed_price_needs_its_own_permission(
    admin_client: TestClient,
    masterdata_session: Session,
    platform_engine: Engine,
    product: dict[str, Any],
    supplier: dict[str, Any],
) -> None:
    second = create_product(admin_client, uom_id=product["uom_id"], sku="SKU-TWO")
    item = _create(admin_client, product, supplier, unit_cost="4.1000").json()
    create_user(
        masterdata_session,
        login="buyer",
        password=PASSWORD,
        permission_codes=["catalog:product:view", "catalog:product:edit"],
    )
    sign_in(admin_client, platform_engine, "buyer", PASSWORD)

    nested = f"/api/v1/products/{product['id']}/suppliers/{item['id']}"
    for price in ("3.9500", None):
        refused = _patch(admin_client, item, unit_cost=price)
        assert refused.status_code == 403, refused.text
        assert refused.json()["error"]["details"]["required_scope"] == PRICE_PERMISSION
        by_product = admin_client.patch(
            nested,
            json={"unit_cost": price},
            headers={**idempotency_headers(), "If-Match": '"1"'},
        )
        assert by_product.status_code == 403, by_product.text
    assert _create(admin_client, second, supplier, unit_cost="0").status_code == 403

    # The rest still saves, also when a form sends the price back unchanged.
    assert _create(admin_client, second, supplier, unit_cost=None).status_code == 201
    saved = _patch(admin_client, item, unit_cost="4.1", lead_time_days=7)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["unit_cost"], saved.json()["lead_time_days"]) == ("4.1000", 7)


def test_SIT_07_migration_gives_the_price_permission_to_everyone_who_edits_products(
    test_database_url: str, platform_engine: Engine
) -> None:
    from app.core.config import get_settings

    _ = platform_engine
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    holders = text(
        "SELECT r.code FROM role_permission rp JOIN role r ON r.id = rp.role_id "
        "WHERE rp.permission_code = :code UNION ALL "
        "SELECT u.login FROM user_permission up JOIN app_user u ON u.id = up.user_id "
        "WHERE up.permission_code = :code ORDER BY 1"
    )

    def who(code: str) -> list[str]:
        with engine.connect() as connection:
            return list(connection.execute(holders, {"code": code}).scalars())

    try:
        command.downgrade(config, "base")
        command.upgrade(config, "20261228_0067")
        with engine.begin() as connection:
            for statement in (
                "INSERT INTO permission (code, domain, name) VALUES "
                "('catalog:product:edit', 'catalog', 'Edit'), "
                "('catalog:product:view', 'catalog', 'View')",
                "INSERT INTO role (id, code, name) VALUES "
                "(gen_random_uuid(), 'BUYER', 'Buyer'), (gen_random_uuid(), 'READER', 'Reader')",
                "INSERT INTO role_permission (role_id, permission_code) "
                "SELECT id, CASE code WHEN 'BUYER' THEN 'catalog:product:edit' "
                "ELSE 'catalog:product:view' END FROM role WHERE code IN ('BUYER', 'READER')",
                "INSERT INTO app_user (id, login, display_name, password_hash) "
                "VALUES (gen_random_uuid(), 'direct', 'Direct', 'x')",
                "INSERT INTO user_permission (user_id, permission_code) "
                "SELECT id, 'catalog:product:edit' FROM app_user WHERE login = 'direct'",
            ):
                connection.execute(text(statement))
        command.upgrade(config, "20261228_0068")
        assert who(PRICE_PERMISSION) == who("catalog:product:edit") == ["BUYER", "direct"]
        command.downgrade(config, "-1")
        assert who(PRICE_PERMISSION) == []
        assert who("catalog:product:edit") == ["BUYER", "direct"]
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
