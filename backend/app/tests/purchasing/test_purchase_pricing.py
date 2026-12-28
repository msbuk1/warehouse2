"""Finding a purchase order line's price (feature 41 slice 4, SIT-03 and SIT-04)."""

from __future__ import annotations

import os
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_purchase_orders import (
    create_po,
    future,
    line_payload,
    make_product,
    make_supplier,
    world,
)

ORDERS = "/api/v1/purchase-orders"
PREVIEW = "/api/v1/purchase-pricing/preview"
_BACKEND_DIR = Path(__file__).resolve().parents[3]


@pytest.fixture()
def w(admin_client: TestClient) -> dict[str, Any]:
    return world(admin_client)


def _agree(
    client: TestClient, w: dict[str, Any], price: str | None, supplier: Any = None
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/supplier-items",
        json={
            "product_id": w["product"]["id"],
            "supplier_id": (supplier or w["supplier"])["id"],
            "unit_cost": price,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _patch(client: TestClient, url: str, version: int, **fields: Any) -> Any:
    headers = {**idempotency_headers(), "If-Match": f'"{version}"'}
    return client.patch(url, json=fields, headers=headers)


def _patch_order(client: TestClient, order: dict[str, Any], **fields: Any) -> Any:
    return _patch(client, f"{ORDERS}/{order['id']}", order["version"], **fields)


def _unpriced(w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    payload = line_payload(w["product"]["id"], **overrides)
    if "unit_cost" not in overrides:
        del payload["unit_cost"]
    return payload


def _order_payload(w: dict[str, Any], *lines: dict[str, Any], **header: Any) -> dict[str, Any]:
    return {
        "supplier_id": w["supplier"]["id"],
        "warehouse_id": w["warehouse"]["id"],
        "lines": list(lines),
        **header,
    }


def _order(client: TestClient, w: dict[str, Any], *lines: dict[str, Any]) -> dict[str, Any]:
    return create_po(client, _order_payload(w, *lines))


def _confirmed(client: TestClient, w: dict[str, Any], price: str) -> dict[str, Any]:
    order = _order(client, w, _unpriced(w, unit_cost=price))
    response = client.post(f"{ORDERS}/{order['id']}/confirm", headers=idempotency_headers())
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _prices(order: dict[str, Any]) -> list[tuple[str, str | None]]:
    return [(f"{Decimal(line['unit_cost']):.2f}", line["price_source"]) for line in order["lines"]]


def test_SIT_03_supplier_item_price_beats_last_purchase_price(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _confirmed(admin_client, w, "3.95")
    assert _prices(_order(admin_client, w, _unpriced(w))) == [("3.95", "LAST_PURCHASE")]

    _agree(admin_client, w, "4.10")
    assert _prices(_order(admin_client, w, _unpriced(w))) == [("4.10", "SUPPLIER_ITEM")]


def test_SIT_03_typed_price_beats_supplier_item(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _agree(admin_client, w, "4.10")

    # A typed price is Typed even when it matches the agreed one.
    order = _order(admin_client, w, _unpriced(w, unit_cost="5"), _unpriced(w, unit_cost="4.10"))
    assert _prices(order) == [("5.00", "TYPED"), ("4.10", "TYPED")]


def test_SIT_03_zero_is_a_price_and_blank_is_not(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _confirmed(admin_client, w, "3.95")
    item = _agree(admin_client, w, None)
    assert _prices(_order(admin_client, w, _unpriced(w))) == [("3.95", "LAST_PURCHASE")]

    url = f"/api/v1/supplier-items/{item['id']}"
    assert _patch(admin_client, url, item["version"], unit_cost="0").status_code == 200
    assert _prices(_order(admin_client, w, _unpriced(w))) == [("0.00", "SUPPLIER_ITEM")]
    assert _prices(_order(admin_client, w, _unpriced(w, unit_cost="0"))) == [("0.00", "TYPED")]


def test_SIT_03_inactive_supplier_item_is_ignored(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    item = _agree(admin_client, w, "4.10")
    url = f"/api/v1/supplier-items/{item['id']}"
    assert _patch(admin_client, url, item["version"], is_active=False).status_code == 200

    refused = admin_client.post(
        ORDERS, json=_order_payload(w, _unpriced(w)), headers=idempotency_headers()
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["details"] == {
        "field": "unit_cost",
        "line": 1,
        "reason": "no_price",
    }


def test_SIT_03_last_purchase_price_skips_cancelled_orders_and_zero_prices(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _confirmed(admin_client, w, "3.95")
    _confirmed(admin_client, w, "0")
    cancelled = _confirmed(admin_client, w, "7.00")
    response = admin_client.post(
        f"{ORDERS}/{cancelled['id']}/cancel",
        json={"reason": "Ordered twice"},
        headers=idempotency_headers(),
    )
    assert response.status_code == 200, response.text
    _order(admin_client, w, _unpriced(w, unit_cost="8.00"))  # Entered, not confirmed.

    assert _prices(_order(admin_client, w, _unpriced(w))) == [("3.95", "LAST_PURCHASE")]


def test_SIT_03_last_purchase_price_is_this_suppliers_and_never_the_same_order(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    other = {**w, "supplier": make_supplier(admin_client, code="SUP-OTHER")}
    _confirmed(admin_client, other, "2.00")
    first = _confirmed(admin_client, w, "3.95")
    second = _confirmed(admin_client, w, "4.50")

    line = second["lines"][0]
    same = {"id": line["id"], "expected_date": line["expected_date"]}
    edited = _patch_order(admin_client, second, lines=[_unpriced(w, **same), _unpriced(w)])
    assert edited.status_code == 200, edited.text
    assert _prices(edited.json()) == [("4.50", "TYPED"), ("3.95", "LAST_PURCHASE")]

    preview = admin_client.post(
        PREVIEW,
        json={
            "supplier_id": w["supplier"]["id"],
            "product_ids": [w["product"]["id"]],
            "purchase_order_id": second["id"],
        },
    ).json()
    assert preview[0]["source_order_number"] == first["document_number"]


def test_SIT_03_a_price_in_another_currency_is_not_used(
    admin_client: TestClient, po_session: Session, w: dict[str, Any]
) -> None:
    _agree(admin_client, w, "4.10")
    _confirmed(admin_client, w, "3.95")

    body = {"supplier_id": w["supplier"]["id"], "product_ids": [w["product"]["id"]]}
    euros = admin_client.post(PREVIEW, json={**body, "currency_code": "EUR"})
    assert euros.status_code == 200, euros.text
    assert euros.json()[0]["unit_cost"] is None


def test_SIT_04_line_records_its_price_source(admin_client: TestClient, w: dict[str, Any]) -> None:
    item = _agree(admin_client, w, "4.10")
    order = _order(admin_client, w, _unpriced(w), _unpriced(w, unit_cost="5"))
    url = f"/api/v1/supplier-items/{item['id']}"
    assert _patch(admin_client, url, item["version"], unit_cost="6").status_code == 200

    def lines(*prices: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            _unpriced(w, id=line["id"], quantity="9", **price)
            for line, price in zip(order["lines"], prices, strict=True)
        ]

    # Left out, or sent back as it was, a price and its source stay as they are.
    for prices in ({}, {}), ({"unit_cost": "4.1000"}, {"unit_cost": "5.0000"}):
        saved = _patch_order(admin_client, order, lines=lines(*prices))
        assert saved.status_code == 200, saved.text
        order = saved.json()
        assert _prices(order) == [("4.10", "SUPPLIER_ITEM"), ("5.00", "TYPED")]

    # Null finds the price again, and a new number is typed.
    saved = _patch_order(
        admin_client, order, lines=lines({"unit_cost": "4.2"}, {"unit_cost": None})
    )
    assert _prices(saved.json()) == [("4.20", "TYPED"), ("6.00", "SUPPLIER_ITEM")]

    copied = admin_client.post(
        f"{ORDERS}/{order['id']}/copy", json={}, headers=idempotency_headers()
    )
    assert copied.status_code == 201, copied.text
    assert _prices(copied.json()) == [("4.20", "TYPED"), ("6.00", "SUPPLIER_ITEM")]


def test_SIT_04_old_lines_say_not_recorded_and_keep_their_price(
    admin_client: TestClient, platform_engine: Engine, w: dict[str, Any]
) -> None:
    _agree(admin_client, w, "4.10")
    order = _order(admin_client, w, _unpriced(w, unit_cost="5"))
    with platform_engine.begin() as connection:
        connection.execute(text("UPDATE purchase_order_line SET price_source = NULL"))

    line = _unpriced(w, id=order["lines"][0]["id"])
    assert _prices(_patch_order(admin_client, order, lines=[line]).json()) == [("5.00", None)]


@pytest.mark.parametrize("send_lines", [True, False], ids=["with lines", "header only"])
def test_SIT_03_changing_the_supplier_finds_prices_again_except_typed_ones(
    admin_client: TestClient, w: dict[str, Any], send_lines: bool
) -> None:
    other = make_supplier(admin_client, code="SUP-OTHER", vat_code_id=w["vat"]["id"])
    _agree(admin_client, w, "4.10")
    order = _order(admin_client, w, _unpriced(w), _unpriced(w, unit_cost="5"))
    lines = [_unpriced(w, id=line["id"]) for line in order["lines"]]
    change = {"supplier_id": other["id"], **({"lines": lines} if send_lines else {})}

    refused = _patch_order(admin_client, order, **change)
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["reason"] == "no_price"

    _agree(admin_client, w, "6.00", supplier=other)
    saved = _patch_order(admin_client, order, **change)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert _prices(body) == [("6.00", "SUPPLIER_ITEM"), ("5.00", "TYPED")]
    # Five of each: 30 + 25, plus 20% VAT.
    assert Decimal(body["line_net_total"]) == Decimal("55")
    assert Decimal(body["grand_total"]) == Decimal("66")


def test_SIT_03_changing_the_product_finds_the_price_again(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _agree(admin_client, w, "4.10")
    product = make_product(admin_client, sku="SKU-002", vat_code_id=w["vat"]["id"])
    second = {**w, "product": product}
    _agree(admin_client, second, "7.00")
    order = _order(admin_client, w, _unpriced(w))

    line = _unpriced(second, id=order["lines"][0]["id"])
    saved = _patch_order(admin_client, order, lines=[line])
    assert _prices(saved.json()) == [("7.00", "SUPPLIER_ITEM")]


def test_SIT_03_a_closed_line_keeps_its_price_when_the_supplier_changes(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    other = make_supplier(admin_client, code="SUP-OTHER", vat_code_id=w["vat"]["id"])
    _agree(admin_client, w, "4.10")
    _agree(admin_client, w, "6.00", supplier=other)
    expected = future()
    order = _order(
        admin_client, w, _unpriced(w, expected_date=expected), _unpriced(w, expected_date=expected)
    )
    confirm = f"{ORDERS}/{order['id']}/confirm"
    assert admin_client.post(confirm, headers=idempotency_headers()).status_code == 200
    closed = admin_client.post(
        f"{ORDERS}/{order['id']}/lines/{order['lines'][0]['id']}/close-short",
        json={"reason": "Not needed"},
        headers=idempotency_headers(),
    )
    assert closed.status_code == 200, closed.text

    lines = [_unpriced(w, id=row["id"], expected_date=expected) for row in order["lines"]]
    saved = _patch_order(admin_client, closed.json(), supplier_id=other["id"], lines=lines)
    assert saved.status_code == 200, saved.text
    assert _prices(saved.json()) == [("4.10", "SUPPLIER_ITEM"), ("6.00", "SUPPLIER_ITEM")]


def test_SIT_03_preview_gives_the_price_the_order_will_use(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _agree(admin_client, w, "4.10")
    bare = make_product(admin_client, sku="SKU-002", vat_code_id=w["vat"]["id"])
    wanted = [bare["id"], w["product"]["id"]]

    rows = admin_client.post(
        PREVIEW, json={"supplier_id": w["supplier"]["id"], "product_ids": wanted}
    ).json()
    assert [row["product_id"] for row in rows] == wanted
    assert [(row["unit_cost"], row["price_source"]) for row in rows] == [
        (None, None),
        ("4.1000", "SUPPLIER_ITEM"),
    ]


def test_SIT_03_preview_needs_permission_to_see_purchase_orders(
    admin_client: TestClient, po_session: Session, platform_engine: Engine, w: dict[str, Any]
) -> None:
    create_user(
        po_session,
        login="picker",
        password="password-123456",
        permission_codes=["catalog:product:view"],
    )
    sign_in(admin_client, platform_engine, "picker", "password-123456")

    body = {"supplier_id": w["supplier"]["id"], "product_ids": [w["product"]["id"]]}
    assert admin_client.post(PREVIEW, json=body).status_code == 403


def test_SIT_04_migration_keeps_order_lines_in_both_directions(
    test_database_url: str, platform_engine: Engine, admin_client: TestClient, w: dict[str, Any]
) -> None:
    from app.core.config import get_settings

    order = _order(admin_client, w, _unpriced(w, unit_cost="5"))
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()

    def line() -> dict[str, Any]:
        with platform_engine.connect() as connection:
            row = connection.execute(text("SELECT * FROM purchase_order_line")).one()
            return dict(row._mapping)

    try:
        assert line()["price_source"] == "TYPED"
        platform_engine.dispose()
        command.downgrade(config, "20261228_0070")
        assert "price_source" not in line()
        platform_engine.dispose()
        command.upgrade(config, "head")
        after = line()
        assert (str(after["id"]), after["unit_cost"]) == (order["lines"][0]["id"], Decimal("5"))
        assert after["price_source"] is None
    finally:
        command.upgrade(config, "head")
        os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
        get_settings.cache_clear()
