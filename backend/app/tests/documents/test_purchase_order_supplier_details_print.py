"""Supplier details on the printed purchase order (feature 41 slice 6, SIT-05)."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from app.tests.documents.test_documents import default_template, find_blocks
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing.test_purchase_orders import standard_po, world

_PART = {"supplier_part_number": "ABC-1"}
_DESCRIPTION = 1


def _terms(code: str, location: str) -> dict[str, str]:
    return {
        "incoterm_code": code,
        "incoterm_version": "2020",
        "incoterm_location": location,
    }


def _patch(client: TestClient, url: str, **fields: Any) -> None:
    headers = {**idempotency_headers(), "If-Match": f'"{client.get(url).json()["version"]}"'}
    response = client.patch(url, json=fields, headers=headers)
    assert response.status_code == 200, response.text


def _printed(client: TestClient, order_id: str) -> tuple[dict[str, Any], list[str]]:
    """The terms and instructions blocks, and the first line, of a printed order."""

    template = default_template(client, "purchase_order")
    response = client.get(
        f"/api/v1/documents/templates/{template['id']}/preview-data",
        params={"record_id": order_id},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    columns = find_blocks(resolved, "pre_grid", "column")
    fields = {
        block["field"]: {**block, "column_visible": column.get("visible", True)}
        for column in columns
        for block in column["blocks"]
        if block["kind"] == "field"
    }
    row: list[str] = find_blocks(resolved, "grid", "table")[0]["rows"][0]
    return fields, row


def test_SIT_05_order_prints_its_supplier_details(admin_client: TestClient) -> None:
    w = world(admin_client)
    supplier = f"/api/v1/suppliers/{w['supplier']['id']}"
    warehouse = f"/api/v1/warehouses/{w['warehouse']['id']}"
    _patch(admin_client, supplier, **_terms("DAP", "Crewe"))
    _patch(admin_client, warehouse, goods_in_instructions="Deliveries 08:00 to 15:00")
    item = admin_client.post(
        "/api/v1/supplier-items",
        json={
            "product_id": w["product"]["id"],
            "supplier_id": w["supplier"]["id"],
            **_PART,
            **_terms("FCA", "Shanghai"),
        },
        headers=idempotency_headers(),
    )
    assert item.status_code == 201, item.text
    order = standard_po(admin_client, w)

    # What prints is what the order was saved with, not what the records say now.
    _patch(admin_client, supplier, **_terms("EXW", "Leeds"))
    _patch(admin_client, warehouse, goods_in_instructions="Closed")

    fields, row = _printed(admin_client, order["id"])
    assert fields["delivery_terms"]["value"] == "DAP Crewe (Incoterms 2020)"
    assert fields["goods_in_instructions"]["value"] == "Deliveries 08:00 to 15:00"
    assert fields["goods_in_instructions"]["column_visible"]
    assert row[_DESCRIPTION].split("\n")[1:] == [
        "Your code: ABC-1",
        "Delivery: FCA Shanghai (Incoterms 2020)",
    ]


def test_SIT_05_order_prints_no_empty_headings(admin_client: TestClient) -> None:
    order = standard_po(admin_client, world(admin_client))
    fields, row = _printed(admin_client, order["id"])

    assert fields["delivery_terms"]["visible"] is False
    assert not fields["goods_in_instructions"]["column_visible"]
    assert row[_DESCRIPTION] == order["lines"][0]["product_description"]


def test_SIT_05_designer_offers_the_supplier_details(admin_client: TestClient) -> None:
    response = admin_client.get(
        "/api/v1/documents/field-catalogue", params={"document_type": "purchase_order"}
    )
    assert response.status_code == 200, response.text
    for key in (
        "delivery_terms",
        "goods_in_instructions",
        "supplier_part_number",
        "line_delivery_terms",
        "description_and_supplier_details",
    ):
        assert f'"{key}"' in response.text
