"""Record inspector endpoints (feature 40; INS-01, INS-03 to INS-05)."""

from __future__ import annotations

import uuid
from dataclasses import replace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.domains.reporting.field_catalogue import Sensitivity
from app.domains.reporting.inspector_routes import router
from app.domains.reporting.record_types import RECORD_TYPES
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.masterdata_helpers import create_customer, create_supplier, idempotency_headers
from app.tests.purchasing.test_purchase_orders import line_payload, make_vat, standard_po
from app.tests.purchasing.test_purchase_orders import world as purchasing_world
from app.tests.sales.test_fulfilment import acknowledge_ok
from app.tests.sales.test_sales_invoices import (
    credit_line,
    inv_line,
    issue_credit_note,
    issue_invoice_ok,
    post_receipt_ok,
    receipt_alloc,
    sales_world,
    shipped_order,
)
from app.tests.sales.test_sales_orders import line_payload as sales_line_payload
from app.tests.sales.test_sales_orders import standard_so

PASSWORD = "inspector-password-123"
CUSTOMER_VIEW = "partners:customer:view"


def _sign_in_as(
    client: TestClient, session: Session, engine: Engine, login: str, *permissions: str
) -> uuid.UUID:
    """Sign in a new user with the Reporting role and the named permissions."""

    role = f"EXTRA_{login.upper()}"
    create_role(session, code=role, permission_codes=["dashboard:view", *permissions])
    user = create_user(session, login=login, password=PASSWORD, role_codes=["REPORTING", role])
    sign_in(client, engine, login, PASSWORD)
    return user.id


def _url(record_type: str, record_id: str, relation: str | None = None) -> str:
    url = f"/api/v1/inspector/{record_type}/{record_id}"
    return f"{url}/related/{relation}" if relation else url


def _get(client: TestClient, url: str) -> dict[str, Any]:
    response = client.get(url)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _fields(body: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {field["key"]: field for field in body["fields"]}


# --- INS-01: only the Reporting role ----------------------------------------


def test_INS_01_inspector_requires_reporting_permission(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    customer = create_customer(admin_client)
    create_role(reporting_session, code="PARTNERS", permission_codes=[CUSTOMER_VIEW])
    create_user(reporting_session, login="partner", password=PASSWORD, role_codes=["PARTNERS"])
    sign_in(admin_client, platform_engine, "partner", PASSWORD)

    assert admin_client.get(f"/api/v1/customers/{customer['id']}").status_code == 200
    assert admin_client.get(_url("customer", customer["id"])).status_code == 403
    related = _url("customer", customer["id"], "delivery_addresses")
    assert admin_client.get(related).status_code == 403


def test_INS_01_administrator_without_reporting_role_is_refused(admin_client: TestClient) -> None:
    customer = create_customer(admin_client)

    assert admin_client.get(_url("customer", customer["id"])).status_code == 403


# --- INS-03: the record's own permission, and related records ---------------


def test_INS_03_record_view_permission_is_also_required(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    customer, supplier = create_customer(admin_client), create_supplier(admin_client)
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", CUSTOMER_VIEW)

    assert admin_client.get(_url("customer", customer["id"])).status_code == 200
    assert admin_client.get(_url("supplier", supplier["id"])).status_code == 403
    assert admin_client.get(_url("supplier", supplier["id"], "products")).status_code == 403
    assert admin_client.get(_url("customer", str(uuid.uuid4()))).status_code == 404
    assert admin_client.get(_url("app_user", customer["id"])).status_code == 404


def test_INS_03_related_types_without_permission_are_omitted(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    world = sales_world(admin_client, reporting_session)
    order, _shipment = shipped_order(admin_client, world)
    customer_id = world["customer"]["id"]
    _sign_in_as(
        admin_client,
        reporting_session,
        platform_engine,
        "reader",
        CUSTOMER_VIEW,
        "sales:order:view",
    )

    related = _get(admin_client, _url("customer", customer_id))["related"]
    assert {item["key"]: item["count"] for item in related} == {
        "delivery_addresses": 1,  # the MAIN address made with the customer (CDA-01)
        "sales_orders": 1,
    }
    page = _get(admin_client, _url("customer", customer_id, "sales_orders"))
    assert page["table"] == "sales_order"
    assert [column["key"] for column in page["columns"]][:3] == [
        "document_number",
        "order_date",
        "status",
    ]
    (row,) = page["data"]
    assert row["id"] == order["id"]
    assert row["values"]["document_number"]["value"] == order["document_number"]
    assert row["values"]["grand_total"]["value"] == order["grand_total"]
    assert admin_client.get(_url("customer", customer_id, "shipments")).status_code == 403


def test_INS_03_every_related_list_opens_and_links_to_its_records(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    world = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, world)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    supplier = create_supplier(admin_client)
    vat = make_vat(admin_client)
    purchase_order = standard_po(
        admin_client,
        {**world, "supplier": supplier},
        lines=[line_payload(world["product"]["id"], vat_code_id=vat["id"])],
    )
    ids = {
        "customer": world["customer"]["id"],
        "supplier": supplier["id"],
        "product": world["product"]["id"],
        "sales_order": order["id"],
        "purchase_order": purchase_order["id"],
        "sales_invoice": invoice["id"],
    }
    granted = {record.view_permission for record in RECORD_TYPES.values()}
    granted |= {
        item.view_permission for record in RECORD_TYPES.values() for item in record.relations
    }
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", *sorted(granted))

    for record_type, record in RECORD_TYPES.items():
        counts = _get(admin_client, _url(record_type, ids[record_type]))["related"]
        assert [item["key"] for item in counts] == [item.key for item in record.relations]
        for item in counts:
            page = _get(admin_client, _url(record_type, ids[record_type], item["key"]))
            assert page["pagination"]["total"] == len(page["data"]) == item["count"]

    lines = _get(admin_client, _url("product", ids["product"], "sales_order_lines"))["data"]
    assert lines[0]["values"]["sales_order_id"] == {
        "value": order["id"],
        "link": {
            "table": "sales_order",
            "code": None,
            "name": order["document_number"],
            "can_open": True,
        },
    }
    # The location shows its code, but this user may not open it.
    stock = _get(admin_client, _url("product", ids["product"], "stock_balances"))["data"]
    assert stock[0]["values"]["location_id"]["link"]["code"] == world["loc_a"]["code"]
    assert stock[0]["values"]["location_id"]["link"]["can_open"] is False
    assert admin_client.get(_url("product", ids["product"], "nothing")).status_code == 404


def test_INS_03_related_records_come_in_pages(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    customer, other = (create_customer(admin_client, code=code) for code in ("CUS-1", "CUS-2"))
    for owner, codes in ((customer, ("D1", "D2", "D3")), (other, ("D9",))):
        for code in codes:
            response = admin_client.post(
                f"/api/v1/customers/{owner['id']}/delivery-addresses",
                json={"code": code, "name": code, "address_line1": "1 Dock Road", "city": "Crewe"},
                headers=idempotency_headers(),
            )
            assert response.status_code == 201, response.text
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", CUSTOMER_VIEW)
    url = _url("customer", customer["id"], "delivery_addresses")

    pages = [_get(admin_client, f"{url}?page={page}&page_size=2") for page in (1, 2)]
    codes_seen = [[row["values"]["code"]["value"] for row in page["data"]] for page in pages]
    assert codes_seen == [["D3", "D2"], ["D1", "MAIN"]]
    assert pages[0]["pagination"] == {"page": 1, "page_size": 2, "total": 4, "pages": 2}
    assert admin_client.get(f"{url}?page_size=101").status_code == 422


@pytest.mark.parametrize("record_type", ["purchase_order", "sales_order", "sales_invoice"])
def test_INS_03_document_lines_come_in_their_own_order(
    record_type: str, admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    quantities = [str(count) for count in range(1, 9)]
    if record_type == "purchase_order":
        world = purchasing_world(admin_client)
        lines = [line_payload(world["product"]["id"], quantity=count) for count in quantities]
        document = standard_po(admin_client, world, lines=lines)
    else:
        # Services need no stock or shipment before they are invoiced.
        world = sales_world(admin_client, reporting_session)
        service = world["service_product"]["id"]
        lines = [sales_line_payload(service, quantity=count) for count in quantities]
        document = standard_so(admin_client, world, lines=lines)
    if record_type == "sales_invoice":
        acknowledge_ok(admin_client, document["id"])
        billed = [
            {"sales_order_line_id": line["id"], "quantity": line["quantity"]}
            for line in document["lines"]
        ]
        document = issue_invoice_ok(admin_client, document, billed)
    permission = RECORD_TYPES[record_type].view_permission
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", permission)

    page = _get(admin_client, _url(record_type, document["id"], "lines"))
    numbers = [row["values"]["line_number"]["value"] for row in page["data"]]
    assert numbers == list(range(1, 9))


def test_INS_03_sales_invoice_leads_to_its_order_receipts_and_credit_notes(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    world = sales_world(admin_client, reporting_session)
    order, shipment = shipped_order(admin_client, world)
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, shipment["lines"][0]["id"], "5")]
    )
    receipt = post_receipt_ok(
        admin_client, world["customer"]["id"], "1.0000", [receipt_alloc(invoice["id"], "1.0000")]
    )
    credited = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert credited.status_code == 201, credited.text
    note = credited.json()
    _sign_in_as(
        admin_client,
        reporting_session,
        platform_engine,
        "reader",
        "sales:invoice:view",
        "finance:receipt:view",
    )

    body = _get(admin_client, _url("sales_invoice", invoice["id"]))
    fields = _fields(body)
    # The order's number shows, but this user may not open the order.
    assert fields["sales_order_id"]["content"]["link"] == {
        "table": "sales_order",
        "code": None,
        "name": order["document_number"],
        "can_open": False,
    }
    assert fields["shipment_id"]["content"]["link"]["name"] == shipment["document_number"]
    assert fields["created_by"]["access"] == "visible"
    counts = {item["key"]: item["count"] for item in body["related"]}
    assert counts == {
        "lines": 1,
        "charges": 0,
        "credit_notes": 1,
        "receipt_allocations": 1,
        "write_offs": 0,
    }

    (applied,) = _get(admin_client, _url("sales_invoice", invoice["id"], "receipt_allocations"))[
        "data"
    ]
    assert applied["values"]["payment_id"]["link"] == {
        "table": "payment",
        "code": None,
        "name": receipt["document_number"],
        "can_open": True,
    }
    credits_url = _url("sales_invoice", invoice["id"], "credit_notes")
    assert [row["id"] for row in _get(admin_client, credits_url)["data"]] == [note["id"]]
    original = _fields(_get(admin_client, _url("sales_invoice", note["id"])))
    credited_link = original["original_invoice_id"]["content"]["link"]
    assert credited_link["name"] == invoice["document_number"]


def test_INS_03_a_record_without_its_own_page_is_never_a_link(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    world = sales_world(admin_client, reporting_session)
    order = standard_so(admin_client, world)
    permissions = ("sales:order:view", "partners:customer:view")
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", *permissions)

    fields = _fields(_get(admin_client, _url("sales_order", order["id"])))
    assert fields["customer_id"]["content"]["link"]["can_open"] is True
    # A delivery address is part of the customer's page.
    assert fields["delivery_address_id"]["content"]["link"]["can_open"] is False


# --- INS-04: read-only ------------------------------------------------------


def test_INS_04_inspector_has_no_write_endpoints() -> None:
    methods = {method for route in router.routes for method in getattr(route, "methods", ())}

    assert methods == {"GET"}


# --- INS-05: sensitivity ----------------------------------------------------


def test_INS_05_every_declared_field_is_returned_in_order(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    customer = create_customer(admin_client, email="orders@example.com", credit_limit="1500.5000")
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", CUSTOMER_VIEW)

    body = _get(admin_client, _url("customer", customer["id"]))
    assert [field["key"] for field in body["fields"]] == [
        spec.key for spec in RECORD_TYPES["customer"].fields
    ]
    fields = _fields(body)
    assert fields["email"]["content"]["value"] == "orders@example.com"
    assert fields["credit_limit"]["content"]["value"] == "1500.5000"
    assert fields["credit_hold"]["content"]["value"] is False
    assert fields["phone"] == {
        "key": "phone",
        "label": "Phone",
        "kind": "text",
        "access": "visible",
        "content": {"value": None, "link": None},
    }


def test_INS_05_restricted_value_needs_the_named_permission(
    admin_client: TestClient, reporting_session: Session, platform_engine: Engine
) -> None:
    accounts = admin_client.get("/api/v1/bank-accounts").json()["data"]
    customer = create_customer(admin_client, default_bank_account_id=accounts[0]["id"])
    url = _url("customer", customer["id"])

    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", CUSTOMER_VIEW)
    response = admin_client.get(url)
    withheld = _fields(response.json())["default_bank_account_id"]
    assert (withheld["access"], withheld["content"]) == ("no_permission", None)
    assert accounts[0]["id"] not in response.text
    assert accounts[0]["name"] not in response.text

    _sign_in_as(
        admin_client,
        reporting_session,
        platform_engine,
        "treasurer",
        CUSTOMER_VIEW,
        "accounting:bank:view",
    )
    shown = _fields(_get(admin_client, url))["default_bank_account_id"]
    assert shown["access"] == "visible"
    assert shown["content"]["value"] == accounts[0]["id"]
    assert shown["content"]["link"]["name"] == accounts[0]["name"]


def test_INS_05_hidden_fields_never_return_values(
    admin_client: TestClient,
    reporting_session: Session,
    platform_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # No field is Hidden today, so declare one for this test.
    record = RECORD_TYPES["customer"]
    fields = tuple(
        replace(spec, sensitivity=Sensitivity.HIDDEN) if spec.key == "tax_status" else spec
        for spec in record.fields
    )
    monkeypatch.setitem(RECORD_TYPES, "customer", replace(record, fields=fields))
    customer = create_customer(admin_client)
    _sign_in_as(admin_client, reporting_session, platform_engine, "reader", CUSTOMER_VIEW)

    hidden = _fields(_get(admin_client, _url("customer", customer["id"])))["tax_status"]
    assert (hidden["label"], hidden["access"]) == ("Tax status", "hidden")
    assert hidden["content"] is None
