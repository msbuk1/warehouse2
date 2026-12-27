"""Billing and delivery addresses on sales orders (feature 39: CDA-01, CDA-04…CDA-06)."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.domains.sales.invoices.models import SalesInvoice
from app.tests.masterdata_helpers import create_customer, idempotency_headers
from app.tests.sales.test_sales_invoices import (
    inv_line,
    issue_invoice_ok,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_orders import (
    command,
    get_so,
    patch_ok,
    patch_so,
    standard_so,
    world,
)

DEPOT: dict[str, Any] = {
    "code": "DEPOT",
    "name": "Crewe depot",
    "address_line1": "Unit 9",
    "city": "Crewe",
    "postcode": "CW1 2AB",
    "country_code": "GB",
}


def _addresses(customer: dict[str, Any]) -> str:
    return f"/api/v1/customers/{customer['id']}/delivery-addresses"


def _add_address(client: TestClient, customer: dict[str, Any], **values: Any) -> dict[str, Any]:
    response = client.post(
        _addresses(customer), json={**DEPOT, **values}, headers=idempotency_headers()
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _change_address(
    client: TestClient, customer: dict[str, Any], address: dict[str, Any], **values: Any
) -> dict[str, Any]:
    response = client.patch(
        f"{_addresses(customer)}/{address['id']}",
        json=values,
        headers={**idempotency_headers(), "If-Match": f'"{address["version"]}"'},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _move_customer(client: TestClient, customer: dict[str, Any]) -> None:
    response = client.patch(
        f"/api/v1/customers/{customer['id']}",
        json={"address_line1": "22 New Road", "city": "Newtown"},
        headers={**idempotency_headers(), "If-Match": f'"{customer["version"]}"'},
    )
    assert response.status_code == 200, response.text


def _reason(response: Any) -> Any:
    return response.json()["error"]["details"].get("reason")


def test_CDA_04_order_uses_default_delivery_address(admin_client: TestClient) -> None:
    w = world(admin_client)
    before = standard_so(admin_client, w)
    assert before["delivery_address_name"] == "Main address"
    assert before["delivery_city"] == "Townsworth"

    depot = _add_address(admin_client, w["customer"], is_default=True)
    order = standard_so(admin_client, w)

    assert order["delivery_address_id"] == depot["id"]
    assert order["delivery_address_name"] == "Crewe depot"
    assert (order["delivery_address_line1"], order["delivery_city"]) == ("Unit 9", "Crewe")
    # The billing address is separate from where the goods go (CDA-01).
    assert order["customer_city"] == "Townsworth"


def test_CDA_04_other_active_address_can_be_chosen(admin_client: TestClient) -> None:
    w = world(admin_client)
    depot = _add_address(admin_client, w["customer"])
    order = standard_so(admin_client, w, delivery_address_id=depot["id"])
    assert order["delivery_city"] == "Crewe"

    main_id = standard_so(admin_client, w)["delivery_address_id"]
    changed = patch_ok(admin_client, order["id"], {"delivery_address_id": main_id})
    assert (changed["delivery_address_id"], changed["delivery_city"]) == (main_id, "Townsworth")


def test_CDA_04_other_customers_address_is_refused(admin_client: TestClient) -> None:
    w = world(admin_client)
    other = create_customer(admin_client, code="CDA-OTHER", vat_code_id=w["vat"]["id"])
    theirs = _add_address(admin_client, other)
    order = standard_so(admin_client, w)

    def patch(payload: dict[str, Any]) -> Any:
        return patch_so(admin_client, order["id"], payload, etag=f'"{order["version"]}"')

    refused = patch({"delivery_address_id": theirs["id"]})
    assert (refused.status_code, _reason(refused)) == (422, "address_not_found")
    unknown = patch({"delivery_address_id": str(uuid.uuid4())})
    assert (unknown.status_code, _reason(unknown)) == (422, "address_not_found")

    own = _add_address(admin_client, w["customer"])
    _change_address(admin_client, w["customer"], own, is_active=False)
    inactive = patch({"delivery_address_id": own["id"]})
    assert (inactive.status_code, _reason(inactive)) == (422, "address_inactive")
    both = patch({"delivery_address_id": order["delivery_address_id"], "delivery_city": "Hull"})
    assert (both.status_code, _reason(both)) == (422, "address_chosen_and_typed")


def test_CDA_04_one_off_address_is_not_saved_to_customer(admin_client: TestClient) -> None:
    w = world(admin_client)
    order = standard_so(admin_client, w, delivery_address_line1="Site 4", delivery_city="Hull")
    assert (order["delivery_address_id"], order["delivery_address_name"]) == (None, None)
    assert order["delivery_city"] == "Hull"

    saved = admin_client.get(_addresses(w["customer"])).json()["data"]
    assert [row["code"] for row in saved] == ["MAIN"]

    # Sending back unchanged values keeps the saved address, as the form does.
    linked = standard_so(admin_client, w)
    same = patch_ok(
        admin_client, linked["id"], {"delivery_city": "Townsworth", "reference": "PO 1"}
    )
    assert same["delivery_address_id"] == linked["delivery_address_id"]
    typed = patch_ok(admin_client, linked["id"], {"delivery_city": "Hull"})
    assert typed["delivery_address_id"] is None
    assert typed["delivery_address_line1"] == "1 High Street"


def test_CDA_04_changing_customer_resets_the_address(admin_client: TestClient) -> None:
    w = world(admin_client)
    other = create_customer(
        admin_client,
        code="CDA-NEXT",
        vat_code_id=w["vat"]["id"],
        payment_term_id=w["term"]["id"],
        address_line1="5 Side Street",
        city="Selby",
    )
    order = standard_so(admin_client, w, delivery_address_line1="Site 4", delivery_city="Hull")

    changed = patch_ok(admin_client, order["id"], {"customer_id": other["id"]})

    assert changed["delivery_address_name"] == "Main address"
    assert changed["delivery_city"] == "Selby"
    assert changed["delivery_postcode"] is None


def test_CDA_05_order_address_survives_master_data_edit(admin_client: TestClient) -> None:
    w = world(admin_client)
    depot = _add_address(admin_client, w["customer"], is_default=True)
    order = standard_so(admin_client, w)

    depot = _change_address(admin_client, w["customer"], depot, city="Nantwich")
    # Sending back the same address with another edit does not refresh it.
    edited = patch_ok(
        admin_client, order["id"], {"delivery_address_id": depot["id"], "reference": "PO 2"}
    )
    assert edited["delivery_city"] == "Crewe"
    assert standard_so(admin_client, w)["delivery_city"] == "Nantwich"


def test_CDA_05_copy_keeps_values_and_drops_inactive_address(admin_client: TestClient) -> None:
    w = world(admin_client)
    depot = _add_address(admin_client, w["customer"])
    order = standard_so(admin_client, w, delivery_address_id=depot["id"])

    copied = command(admin_client, order["id"], "copy").json()
    assert (copied["delivery_address_id"], copied["delivery_city"]) == (depot["id"], "Crewe")

    _change_address(admin_client, w["customer"], depot, is_active=False)
    later = command(admin_client, order["id"], "copy").json()
    assert (later["delivery_address_id"], later["delivery_city"]) == (None, "Crewe")
    assert get_so(admin_client, order["id"])["delivery_address_id"] == depot["id"]


def test_CDA_01_invoice_uses_billing_address(admin_client: TestClient, so_session: Session) -> None:
    w = sales_world(admin_client, so_session)
    _add_address(admin_client, w["customer"], is_default=True)
    order, shipment = shipped_order(admin_client, w)
    assert shipment["delivery_city"] == "Crewe"

    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    row = so_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert row is not None
    assert (row.customer_address_line1, row.customer_city) == ("1 High Street", "Townsworth")


def test_CDA_06_invoice_uses_billing_address_saved_on_order(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    _move_customer(admin_client, w["customer"])

    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    row = so_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert row is not None and row.customer_city == "Townsworth"


def test_CDA_06_billing_address_can_be_updated_before_invoicing(
    admin_client: TestClient, so_session: Session
) -> None:
    w = sales_world(admin_client, so_session)
    order, shipment = shipped_order(admin_client, w)
    assert order["status"] == 60
    line_id = shipment["lines"][0]["id"]
    first = issue_invoice_ok(admin_client, order, [inv_line(order, line_id, "2")])

    unchanged = command(admin_client, order["id"], "update-billing-address")
    assert (unchanged.status_code, _reason(unchanged)) == (409, "billing_address_unchanged")

    _move_customer(admin_client, w["customer"])
    updated = command(admin_client, order["id"], "update-billing-address")
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert (body["customer_address_line1"], body["customer_city"]) == ("22 New Road", "Newtown")
    assert body["delivery_city"] == "Townsworth"
    assert body["status"] == 60

    second = issue_invoice_ok(admin_client, order, [inv_line(order, line_id, "3")])
    cities = []
    for invoice in (first, second):
        row = so_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
        assert row is not None
        cities.append(row.customer_city)
    assert cities == ["Townsworth", "Newtown"]

    locked = command(admin_client, order["id"], "update-billing-address")
    assert (locked.status_code, _reason(locked)) == (409, "billing_address_locked")
