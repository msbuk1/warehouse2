"""What a purchase order takes from its supplier and warehouse (feature 41 slice 5, SIT-05)."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from app.tests.masterdata_helpers import create_supplier, idempotency_headers
from app.tests.purchasing.test_purchase_orders import create_po, line_payload, world

ORDERS = "/api/v1/purchase-orders"
FIELDS = ("incoterm_code", "incoterm_version", "incoterm_location")
ORDER_DATE = date(2027, 3, 1)


def _terms(code: str, location: str) -> dict[str, str]:
    return dict(zip(FIELDS, (code, "2020", location), strict=True))


def _held(record: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(record[field] for field in FIELDS)


def _patch(client: TestClient, url: str, **fields: Any) -> dict[str, Any]:
    headers = {
        **idempotency_headers(),
        "If-Match": f'"{client.get(url).json()["version"]}"',
    }
    response = client.patch(url, json=fields, headers=headers)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


@pytest.fixture(autouse=True)
def every_rule_active(platform_engine: Engine) -> Iterator[None]:
    """The list is seeded by migration, not emptied between tests, so put it back."""

    yield
    with platform_engine.begin() as connection:
        connection.execute(text("UPDATE incoterm SET is_active = true, row_version = 1"))


@pytest.fixture()
def w(admin_client: TestClient) -> dict[str, Any]:
    """A supplier on DAP Crewe that sells the product as ABC-1 on FCA Shanghai."""

    made = world(admin_client)
    _patch(admin_client, f"/api/v1/suppliers/{made['supplier']['id']}", **_terms("DAP", "Crewe"))
    _patch(
        admin_client,
        f"/api/v1/warehouses/{made['warehouse']['id']}",
        goods_in_instructions="Book a slot",
    )
    made["item"] = _supplier_item(
        admin_client,
        made,
        made["supplier"],
        supplier_part_number="ABC-1",
        lead_time_days=10,
        **_terms("FCA", "Shanghai"),
    )
    return made


def _supplier_item(
    client: TestClient, w: dict[str, Any], supplier: dict[str, Any], **fields: Any
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/supplier-items",
        json={"product_id": w["product"]["id"], "supplier_id": supplier["id"], **fields},
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _order(client: TestClient, w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    line = line_payload(w["product"]["id"], unit_cost="5", expected_date=None)
    return create_po(
        client,
        {
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "order_date": ORDER_DATE.isoformat(),
            "lines": [line],
            **overrides,
        },
    )


def _same_line(order: dict[str, Any]) -> dict[str, Any]:
    line = order["lines"][0]
    return {
        "id": line["id"],
        "product_id": line["product_id"],
        "quantity": "9",
        "expected_date": line["expected_date"],
    }


def test_SIT_05_order_takes_its_details_from_the_supplier_item_and_warehouse(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    order = _order(admin_client, w)
    line = order["lines"][0]

    assert _held(order) == ("DAP", "2020", "Crewe")
    assert order["goods_in_instructions"] == "Book a slot"
    assert line["supplier_part_number"] == "ABC-1"
    assert _held(line) == ("FCA", "2020", "Shanghai")
    assert line["expected_date"] == (ORDER_DATE + timedelta(days=10)).isoformat()

    # A line on the order's own terms does not repeat them.
    same = _order(admin_client, w, **_terms("FCA", "Shanghai"))
    assert _held(same) == ("FCA", "2020", "Shanghai")
    assert _held(same["lines"][0]) == (None, None, None)


def test_SIT_05_order_survives_supplier_item_changes(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    order = _order(admin_client, w)
    supplier_url = f"/api/v1/suppliers/{w['supplier']['id']}"
    _patch(admin_client, supplier_url, **_terms("EXW", "Leeds"))
    _patch(
        admin_client,
        f"/api/v1/supplier-items/{w['item']['id']}",
        supplier_part_number="XYZ-9",
        lead_time_days=99,
        **_terms("FOB", "Ningbo"),
    )

    saved = _patch(
        admin_client,
        f"{ORDERS}/{order['id']}",
        supplier_id=w["supplier"]["id"],
        lines=[_same_line(order), line_payload(w["product"]["id"], unit_cost="5")],
    )
    old, new = saved["lines"]
    assert _held(saved) == ("DAP", "2020", "Crewe")
    assert (old["supplier_part_number"], _held(old)) == ("ABC-1", ("FCA", "2020", "Shanghai"))
    assert old["expected_date"] == order["lines"][0]["expected_date"]
    # A line added now takes what is agreed now.
    assert (new["supplier_part_number"], _held(new)) == ("XYZ-9", ("FOB", "2020", "Ningbo"))


def test_SIT_05_order_keeps_its_goods_in_instructions(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    order = _order(admin_client, w)
    warehouse_url = f"/api/v1/warehouses/{w['warehouse']['id']}"
    _patch(admin_client, warehouse_url, goods_in_instructions="Closed on Fridays")

    url = f"{ORDERS}/{order['id']}"
    saved = _patch(admin_client, url, warehouse_id=w["warehouse"]["id"], reference="REQ-1")
    assert saved["goods_in_instructions"] == "Book a slot"
    assert _order(admin_client, w)["goods_in_instructions"] == "Closed on Fridays"

    # A copy is a new order, so it takes what applies now.
    copied = admin_client.post(f"{url}/copy", json={}, headers=idempotency_headers()).json()
    assert copied["goods_in_instructions"] == "Closed on Fridays"
    assert _held(copied) == ("DAP", "2020", "Crewe")
    assert copied["lines"][0]["supplier_part_number"] == "ABC-1"
    assert _held(copied["lines"][0]) == ("FCA", "2020", "Shanghai")


@pytest.mark.parametrize("send_lines", [True, False], ids=["with lines", "header only"])
def test_SIT_05_a_new_supplier_brings_its_own_details(
    admin_client: TestClient, w: dict[str, Any], send_lines: bool
) -> None:
    order = _order(admin_client, w)
    other = create_supplier(admin_client, code="SUP-OTHER", **_terms("EXW", "Leeds"))
    change = {"lines": [_same_line(order)]} if send_lines else {}

    url = f"{ORDERS}/{order['id']}"
    saved = _patch(admin_client, url, supplier_id=other["id"], **change)
    assert _held(saved) == ("EXW", "2020", "Leeds")
    assert saved["lines"][0]["supplier_part_number"] is None
    assert _held(saved["lines"][0]) == (None, None, None)


def test_SIT_06_an_orders_terms_can_be_changed_and_cleared(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    order = _order(admin_client, w)
    url = f"{ORDERS}/{order['id']}"

    assert _held(_patch(admin_client, url, **_terms("EXW", "Leeds"))) == ("EXW", "2020", "Leeds")
    assert _held(_patch(admin_client, url, reference="REQ-1")) == ("EXW", "2020", "Leeds")
    assert _held(_patch(admin_client, url, incoterm_code=None)) == (None, None, None)

    headers = {**idempotency_headers(), "If-Match": f'"{admin_client.get(url).json()["version"]}"'}
    refused = admin_client.patch(url, json=_terms("DAT", "Leeds"), headers=headers)
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["field"] == "incoterm_code"


def test_SIT_06_a_suppliers_deactivated_term_still_reaches_its_orders(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    rule = admin_client.patch(
        "/api/v1/incoterms/DAP/2020",
        json={"is_active": False},
        headers={**idempotency_headers(), "If-Match": '"1"'},
    )
    assert rule.status_code == 200, rule.text

    order = _order(admin_client, w)
    assert _held(order) == ("DAP", "2020", "Crewe")
    saved = _patch(admin_client, f"{ORDERS}/{order['id']}", **_terms("DAP", "Leeds"))
    assert _held(saved) == ("DAP", "2020", "Leeds")


def test_SIT_02_lead_time_falls_back_to_the_warehouse_then_the_supplier(
    admin_client: TestClient, platform_engine: Engine, w: dict[str, Any]
) -> None:
    def days(**sent: Any) -> int:
        expected = _order(admin_client, w, **sent)["lines"][0]["expected_date"]
        return (date.fromisoformat(expected) - ORDER_DATE).days

    item_url = f"/api/v1/supplier-items/{w['item']['id']}"
    _patch(admin_client, f"/api/v1/suppliers/{w['supplier']['id']}", lead_time_days=30)
    assert days() == 10
    _patch(admin_client, item_url, lead_time_days=0)
    assert days() == 0
    _patch(admin_client, item_url, lead_time_days=None)
    _set_warehouse_lead(platform_engine, 20)
    assert days() == 20
    _set_warehouse_lead(platform_engine, None)
    assert days() == 30


def _set_warehouse_lead(engine: Engine, days: int | None) -> None:
    with engine.begin() as connection:
        connection.execute(text("UPDATE product_warehouse SET lead_time_days = :d"), {"d": days})


def test_SIT_05_inactive_supplier_item_gives_nothing(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    _patch(admin_client, f"/api/v1/supplier-items/{w['item']['id']}", is_active=False)
    line = line_payload(w["product"]["id"], unit_cost="5")
    taken = _order(admin_client, w, lines=[line])["lines"][0]
    assert (taken["supplier_part_number"], _held(taken)) == (None, (None, None, None))


def test_SIT_05_preview_gives_what_the_line_will_take(
    admin_client: TestClient, w: dict[str, Any]
) -> None:
    item_url = f"/api/v1/supplier-items/{w['item']['id']}"
    _patch(admin_client, item_url, moq="50", order_multiple="10")
    row = admin_client.post(
        "/api/v1/purchase-pricing/preview",
        json={
            "supplier_id": w["supplier"]["id"],
            "warehouse_id": w["warehouse"]["id"],
            "order_date": ORDER_DATE.isoformat(),
            "product_ids": [w["product"]["id"]],
        },
    ).json()[0]

    assert row["supplier_part_number"] == "ABC-1"
    assert _held(row) == ("FCA", "2020", "Shanghai")
    assert (float(row["moq"]), float(row["order_multiple"])) == (50, 10)
    assert row["expected_date"] == (ORDER_DATE + timedelta(days=10)).isoformat()
