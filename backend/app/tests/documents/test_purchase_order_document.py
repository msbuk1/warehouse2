"""The default purchase order document (feature 28: DOC-43, DOC-52)."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from app.tests.documents.test_documents import default_template, find_blocks, seeded_layout
from app.tests.documents.test_sales_acknowledgement import DOCUMENT_TYPE, preview, set_profile
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.purchasing import test_purchase_orders as purchasing


def _resolved(client: TestClient, order_id: str) -> dict[str, Any]:
    template = default_template(client, "purchase_order")
    response = preview(client, template["id"], order_id)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _printed_fields(resolved: dict[str, Any]) -> dict[str, str]:
    """Every field block of a resolved document, inside columns or not."""
    blocks = [block for section in resolved["sections"].values() for block in section]
    blocks += [inner for block in blocks for inner in block.get("blocks", [])]
    return {block["field"]: block["value"] for block in blocks if block["kind"] == "field"}


def _type_addresses(engine: Engine, warehouse_address: str) -> None:
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE warehouse SET address = :typed"), {"typed": warehouse_address}
        )
        connection.execute(
            text(
                "UPDATE purchase_order SET supplier_address_line1 = '2 Example Road',"
                " supplier_city = 'Exampleton', supplier_postcode = 'EX2 2EX'"
            )
        )


def test_DOC_52_purchase_order_shares_the_acknowledgement_layout(
    admin_client: TestClient,
) -> None:
    order = purchasing.standard_po(admin_client, purchasing.world(admin_client))
    set_profile(admin_client, company_name="Example Trading Ltd", phone="01632 960000")
    resolved = _resolved(admin_client, order["id"])

    fields = _printed_fields(resolved)
    assert fields["supplier_name"] == order["supplier_name"]
    assert fields["currency_code"] == "GBP"
    assert fields["contact_line"].endswith("quoting the order number above.")
    assert fields["closing_note"].startswith("Please quote the purchase order number")

    sales = seeded_layout(admin_client, DOCUMENT_TYPE)["sections"]
    layout = seeded_layout(admin_client, "purchase_order")["sections"]
    assert layout["page_header"] == sales["page_header"]
    assert layout["page_footer"] == sales["page_footer"]
    labels = [row["label"] for row in find_blocks(resolved, "post_grid", "totals")[0]["rows"]]
    assert labels == ["Net total", "VAT", "Grand total (GBP)"]


@pytest.mark.parametrize(
    "typed",
    [
        "1 Demo Park, Exampleton, Exampleshire, ZZ99 1AA",
        "1 Demo Park,\nExampleton,\n\nExampleshire,\nZZ99 1AA",
    ],
)
def test_DOC_52_addresses_print_one_part_per_line(
    admin_client: TestClient, platform_engine: Engine, typed: str
) -> None:
    order = purchasing.standard_po(admin_client, purchasing.world(admin_client))
    _type_addresses(platform_engine, typed)
    addresses = _resolved(admin_client, order["id"])["sections"]["pre_grid"]
    assert [column["blocks"][0]["text"] for column in addresses[:3]] == [
        "Supplier",
        "Deliver to",
        "Send invoices to",
    ]
    assert addresses[0]["blocks"][2]["value"] == "2 Example Road\nExampleton\nEX2\u00a02EX"
    assert addresses[1]["blocks"][2]["value"] == (
        "1 Demo Park\nExampleton\nExampleshire\nZZ99\u00a01AA"
    )


def test_DOC_43_purchase_order_names_the_buyer_invoice_address_and_terms(
    admin_client: TestClient,
) -> None:
    order = purchasing.standard_po(admin_client, purchasing.world(admin_client))

    before = _printed_fields(_resolved(admin_client, order["id"]))
    assert before["buyer_name"]
    # Nothing is authorised, and no terms are cited, until there is something to say.
    assert before["authorised_line"] == before["terms_line"] == ""

    set_profile(
        admin_client,
        address_line1="2 Example Road",
        postcode="EX2 2EX",
        accounts_payable_email="accounts@example.com",
        purchase_terms_location="www.example.com/terms",
    )
    confirmed = admin_client.post(
        f"/api/v1/purchase-orders/{order['id']}/confirm", json={}, headers=idempotency_headers()
    )
    assert confirmed.status_code == 200, confirmed.text
    after = _printed_fields(_resolved(admin_client, order["id"]))
    assert after["company_address"] == "2 Example Road\nEX2\u00a02EX"
    assert after["accounts_payable_email"] == "accounts@example.com"
    assert after["authorised_line"].startswith("Authorised electronically by ")
    assert after["terms_line"].endswith("available at www.example.com/terms.")
