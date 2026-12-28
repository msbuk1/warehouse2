"""Sales order acknowledgement documents (feature 28: DOC-03, DOC-04, DOC-06).

Tests DOC-26..DOC-37 and DOC-50: real order data, stored PDF snapshots, the
acknowledged-only rule, customer templates, permissions and the fields that
print an address, the VAT by rate, the totals, the currency and the closing wording.
"""

from __future__ import annotations

import hashlib
import uuid
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent
from app.domains.sales.orders.models import SalesOrder
from app.tests.documents.test_documents import (
    PASSWORD,
    create_template,
    create_template_ok,
    default_template,
    find_blocks,
    seeded_layout,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers
from app.tests.sales.test_sales_orders import (
    command,
    get_so,
    line_payload,
    make_charge_definition,
    make_customer,
    make_vat,
    patch_ok,
    standard_so,
    world,
)

DOCUMENT_TYPE = "sales_order_acknowledgement"


def pdf_url(order_id: str) -> str:
    return f"/api/v1/documents/sales-orders/{order_id}/acknowledgement.pdf"


def preview(client: TestClient, template_id: str, order_id: str) -> Any:
    return client.get(
        f"/api/v1/documents/templates/{template_id}/preview-data",
        params={"record_id": order_id},
    )


def acknowledged_so(client: TestClient, w: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    order = standard_so(client, w, **overrides)
    response = command(client, order["id"], "acknowledge")
    assert response.status_code == 200, response.text
    return get_so(client, order["id"])


def attachment_count(session: Session) -> int:
    return session.execute(select(func.count()).select_from(Attachment)).scalar_one()


def test_DOC_36_acknowledgement_resolves_real_order_data(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, code="ACK-DEL", vat_code_id=w["vat"]["id"])
    order = acknowledged_so(
        admin_client,
        w,
        reference="CUST-PO-778",
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(w["service_product"]["id"], quantity="1"),
        ],
        charges=[{"charge_definition_id": definition["id"]}],
        delivery_address_line1="Unit 4 Dock Road",
        delivery_city="Portville",
        delivery_postcode="PV1 1AA",
    )
    # The order reference is a catalogue field a designer can place.
    layout = seeded_layout(admin_client, DOCUMENT_TYPE)
    layout["sections"]["document_header"].append({"type": "field", "field": "reference"})
    template = create_template_ok(admin_client, DOCUMENT_TYPE, "With reference", layout=layout)

    response = preview(admin_client, template["id"], order["id"])
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["sample"] is False

    header = {b["field"]: b["value"] for b in find_blocks(resolved, "document_header", "field")}
    assert header["document_number"] == order["document_number"]
    assert header["reference"] == "CUST-PO-778"
    text = str(resolved["sections"]["pre_grid"])
    for expected in (w["customer"]["name"], "Unit 4 Dock Road", "Portville", w["term"]["code"]):
        assert expected in text

    table = find_blocks(resolved, "grid", "table")[0]
    columns = [column["field"] for column in table["columns"]]
    rows = [dict(zip(columns, row, strict=True)) for row in table["rows"]]
    assert [row["product_sku"] for row in rows] == [w["product"]["sku"], "SVC-001"]
    assert rows[0]["quantity"] == "5"
    assert rows[0]["unit_price"] == "£10.00"
    assert rows[0]["net_amount"] == "£50.00"

    charges = find_blocks(resolved, "post_grid", "table")[0]
    charge_columns = [column["field"] for column in charges["columns"]]
    charge = dict(zip(charge_columns, charges["rows"][0], strict=True))
    assert charge["effective_amount"] == "£5.00"
    # This charge has no name, so its code prints.
    assert charge["definition_name"] == "ACK-DEL"

    totals = {
        row["key"]: row["value"] for row in find_blocks(resolved, "post_grid", "totals")[0]["rows"]
    }
    assert totals == {
        "net_total": "£100.00",
        "charge_net_total": "£5.00",
        "total_net": "£105.00",
        "total_vat": "£21.00",
        "grand_total": "£126.00",
    }

    missing = preview(admin_client, template["id"], str(uuid.uuid4()))
    assert missing.status_code == 404, missing.text


def test_DOC_26_acknowledgement_pdf_is_stored_and_later_edits_keep_the_first_copy(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    w = world(admin_client)
    order = acknowledged_so(admin_client, w)
    default = default_template(admin_client, DOCUMENT_TYPE)
    filename = f"{order['document_number']}.pdf"

    first = admin_client.post(pdf_url(order["id"]))
    assert first.status_code == 200, first.text
    assert first.content.startswith(b"%PDF")
    assert first.headers["content-type"] == "application/pdf"
    assert filename in first.headers["content-disposition"]

    patch_ok(admin_client, order["id"], {"required_date": "2031-05-04"})
    # Generated copies bypass the manual per-record attachment cap.
    app.state.settings.attachment_max_per_record = 1
    second = admin_client.post(pdf_url(order["id"]), json={})
    assert second.status_code == 200, second.text
    assert second.content != first.content

    listed = admin_client.get(f"/api/v1/records/sales_order/{order['id']}/attachments")
    assert listed.status_code == 200, listed.text
    rows = listed.json()["data"]
    assert [row["original_filename"] for row in rows] == [filename, filename]
    storage = AttachmentStorage(app.state.settings.attachment_root)
    digests = {hashlib.sha256(pdf.content).hexdigest(): pdf.content for pdf in (first, second)}
    for digest, content in digests.items():
        assert storage.read(digest) == content

    events = (
        doc_session.execute(select(AuditEvent).where(AuditEvent.action == "document.pdf_generated"))
        .scalars()
        .all()
    )
    assert len(events) == 2
    assert {event.entity_id for event in events} == {order["id"]}
    after: Any = events[0].after_values
    assert after["template_id"] == default["id"]
    assert after["template_version"] == default["version"]
    assert after["sha256"] in digests


def test_DOC_27_acknowledgement_pdf_requires_an_acknowledged_order(
    admin_client: TestClient, doc_session: Session
) -> None:
    w = world(admin_client)
    entered = standard_so(admin_client, w)
    refused = admin_client.post(pdf_url(entered["id"]), json={})
    assert refused.status_code == 409, refused.text
    assert "not_acknowledged" in refused.text

    cancelled = acknowledged_so(admin_client, w)
    response = command(admin_client, cancelled["id"], "cancel", {"reason": "Customer withdrew."})
    assert response.status_code == 200, response.text
    refused = admin_client.post(pdf_url(cancelled["id"]), json={})
    assert refused.status_code == 409, refused.text

    missing = admin_client.post(pdf_url(str(uuid.uuid4())), json={})
    assert missing.status_code == 404, missing.text
    assert attachment_count(doc_session) == 0


def test_DOC_28_acknowledgement_uses_the_customer_template(
    admin_client: TestClient, doc_session: Session
) -> None:
    w = world(admin_client)
    order = acknowledged_so(admin_client, w)
    other = make_customer(admin_client, code="ACK-OTHER", name="Other Customer")

    def scoped(name: str, customer_id: str) -> dict[str, Any]:
        response = create_template(
            admin_client, DOCUMENT_TYPE, name, customer_id=customer_id, is_default=True
        )
        assert response.status_code == 201, response.text
        body: dict[str, Any] = response.json()
        return body

    own = scoped("Own layout", w["customer"]["id"])
    foreign = scoped("Other layout", other["id"])

    generated = admin_client.post(pdf_url(order["id"]), json={})
    assert generated.status_code == 200, generated.text
    event = doc_session.execute(
        select(AuditEvent).where(AuditEvent.action == "document.pdf_generated")
    ).scalar_one()
    after: Any = event.after_values
    assert after["template_id"] == own["id"]

    wrong_type = default_template(admin_client, "purchase_order")
    for template_id in (foreign["id"], wrong_type["id"]):
        rejected = admin_client.post(pdf_url(order["id"]), json={"template_id": template_id})
        assert rejected.status_code == 422, rejected.text
    assert attachment_count(doc_session) == 1


def test_DOC_29_acknowledgement_pdf_permissions(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    order = acknowledged_so(admin_client, w)

    create_user(
        doc_session,
        login="seller29",
        password=PASSWORD,
        permission_codes=["sales:order:view"],
    )
    sign_in(admin_client, platform_engine, "seller29", PASSWORD)
    allowed = admin_client.post(pdf_url(order["id"]), json={})
    assert allowed.status_code == 200, allowed.text

    create_user(
        doc_session,
        login="buyer29",
        password=PASSWORD,
        permission_codes=["purchasing:order:view"],
    )
    sign_in(admin_client, platform_engine, "buyer29", PASSWORD)
    denied = admin_client.post(pdf_url(order["id"]), json={})
    assert denied.status_code == 403, denied.text


def set_profile(client: TestClient, **values: str) -> None:
    url = "/api/v1/documents/company-profile"
    etag = client.get(url).headers["etag"]
    response = client.patch(url, json=values, headers=idempotency_headers() | {"If-Match": etag})
    assert response.status_code == 200, response.text


def template_with(client: TestClient, section: str, *blocks: dict[str, Any]) -> str:
    """A template whose section holds exactly these blocks."""
    layout = seeded_layout(client, DOCUMENT_TYPE)
    layout["sections"][section] = list(blocks)
    template = create_template_ok(client, DOCUMENT_TYPE, f"Only {section}", layout=layout)
    return str(template["id"])


def field(key: str, **extra: Any) -> dict[str, Any]:
    return {"type": "field", "field": key, "width_pct": 100, **extra}


def printed_fields(client: TestClient, template_id: str, order_id: str) -> dict[str, str]:
    response = preview(client, template_id, order_id)
    assert response.status_code == 200, response.text
    blocks = find_blocks(response.json(), "pre_grid", "field")
    return {block["field"]: block["value"] for block in blocks}


def test_DOC_30_an_address_prints_as_one_block(admin_client: TestClient) -> None:
    w = world(admin_client)
    fields = [field("customer_address"), field("delivery_address"), field("company_address")]
    template = template_with(admin_client, "pre_grid", *fields)
    set_profile(admin_client, address_line1="2 Trading Road", postcode="EX2 2EX")

    def printed(**address: str) -> dict[str, str]:
        order = acknowledged_so(
            admin_client, w, **{f"delivery_{key}": value for key, value in address.items()}
        )
        return printed_fields(admin_client, template, order["id"])

    # Empty lines and the domestic country (GB by default) are left out.
    home = printed(
        address_line1="Unit 4 Dock Road",
        address_line2="",
        city="Portville",
        county="Portshire",
        postcode="PV1 1AA",
        country_code="GB",
    )
    assert home["delivery_address"] == "Unit 4 Dock Road\nPortville\nPortshire\nPV1\u00a01AA"
    assert home["company_address"] == "2 Trading Road\nEX2\u00a02EX"
    assert "\n" in home["customer_address"]
    abroad = printed(
        address_line1="Rue 1",
        address_line2="",
        city="Lyon",
        county="",
        postcode="69001",
        country_code="FR",
    )
    assert abroad["delivery_address"] == "Rue 1\nLyon\n69001\nFR"


def test_DOC_33_next_steps_name_a_contact_only_when_there_is_one(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    order_id = acknowledged_so(admin_client, w)["id"]
    keys = ("next_steps_heading", "next_steps", "contact_line", "currency_code")
    template = template_with(admin_client, "pre_grid", *(field(key) for key in keys))

    printed = printed_fields(admin_client, template, order_id)
    assert printed["next_steps_heading"] == "What happens next"
    assert printed["next_steps"].startswith("Please review this acknowledgement")
    assert printed["currency_code"] == "GBP"
    assert printed["contact_line"] == ""

    set_profile(admin_client, phone="01632 960000", email="sales@example.com")
    printed = printed_fields(admin_client, template, order_id)
    assert "01632 960000 or sales@example.com" in printed["contact_line"]


def test_DOC_34_charge_totals_print_only_when_there_are_charges(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, code="ACK-DEL", vat_code_id=w["vat"]["id"])
    rows = ["net_total", "charge_net_total", "total_net", "total_vat", "grand_total"]
    template = template_with(admin_client, "post_grid", {"type": "totals", "rows": rows})

    def totals(**overrides: Any) -> list[tuple[str, str]]:
        order = acknowledged_so(admin_client, w, **overrides)
        resolved = preview(admin_client, template, order["id"]).json()
        printed = find_blocks(resolved, "post_grid", "totals")[0]["rows"]
        return [(row["label"], row["value"]) for row in printed]

    assert totals() == [
        ("Net total", "£50.00"),
        ("VAT", "£10.00"),
        ("Grand total (GBP)", "£60.00"),
    ]
    assert totals(charges=[{"charge_definition_id": definition["id"]}]) == [
        ("Goods net", "£50.00"),
        ("Carriage and charges net", "£5.00"),
        ("Total net", "£55.00"),
        ("Total VAT", "£11.00"),
        ("Grand total (GBP)", "£66.00"),
    ]


def test_DOC_37_mixed_vat_rates_print_a_summary_that_agrees_with_the_totals(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    zero = make_vat(admin_client, code="SAL0", rate="0.0000")
    definition = make_charge_definition(admin_client, code="ACK-ZERO", vat_code_id=zero["id"])
    columns = ("vat_rate_label", "net_amount", "vat_amount")
    table = {
        "type": "table",
        "source": "vat_summary",
        "columns": [{"field": key, "width_pct": 33} for key in columns],
    }
    template = template_with(admin_client, "post_grid", table)

    def summary(**overrides: Any) -> list[list[str]]:
        order = acknowledged_so(admin_client, w, **overrides)
        resolved = preview(admin_client, template, order["id"]).json()
        rows: list[list[str]] = find_blocks(resolved, "post_grid", "table")[0]["rows"]
        return rows

    # One rate needs no summary, so nothing prints.
    lines = [line_payload(w["product"]["id"], quantity="5")]
    assert summary(lines=lines) == []
    charges = [{"charge_definition_id": definition["id"]}]
    assert summary(lines=lines, charges=charges) == [
        ["20%", "£50.00", "£10.00"],
        ["0%", "£5.00", "£0.00"],
    ]


def test_DOC_35_default_layout_prints_both_addresses_and_the_seller(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    order = acknowledged_so(admin_client, w, reference="CUST-PO-778")
    template = default_template(admin_client, DOCUMENT_TYPE)

    def printed() -> dict[str, dict[str, Any]]:
        response = preview(admin_client, template["id"], order["id"])
        assert response.status_code == 200, response.text
        blocks = [block for section in response.json()["sections"].values() for block in section]
        blocks += [inner for block in blocks for inner in block.get("blocks", [])]
        return {block["field"]: block for block in blocks if block["kind"] == "field"}

    # Nothing is claimed about a company that has not filled in its profile.
    empty = printed()
    assert empty["reference"]["label"] == "Your reference"
    assert empty["reference"]["value"] == "CUST-PO-778"
    assert empty["customer_address"]["value"] and empty["delivery_address"]["value"]
    assert empty["company_registration_line"]["value"] == ""
    assert empty["company_office_line"]["value"] == ""

    set_profile(
        admin_client,
        company_name="Example Trading Ltd",
        address_line1="2 Trading Road",
        postcode="EX2 2EX",
        vat_registration_number="GB123456789",
    )
    partial = printed()
    line = partial["company_registration_line"]["value"]
    assert line == "Example Trading Ltd. VAT number GB123456789."
    assert partial["company_office_line"]["value"] == "2 Trading Road, EX2 2EX"

    set_profile(
        admin_client,
        company_registration_number="01234567",
        registered_in="England and Wales",
        registered_office="1 Example Way, EX1 1EX",
    )
    full = printed()
    assert full["company_registration_line"]["value"] == (
        "Example Trading Ltd. Registered in England and Wales, company number 01234567. "
        "VAT number GB123456789."
    )
    assert full["company_office_line"]["value"] == "Registered office: 1 Example Way, EX1 1EX"


def test_DOC_50_amounts_print_in_the_currency_of_the_order(
    admin_client: TestClient, doc_session: Session
) -> None:
    w = world(admin_client)
    order_id = acknowledged_so(admin_client, w)["id"]
    order = doc_session.get(SalesOrder, uuid.UUID(order_id))
    assert order is not None
    order.currency_code = "EUR"
    order.exchange_rate = Decimal("1.15")
    order.rate_source = "MANUAL"
    doc_session.commit()

    template = default_template(admin_client, DOCUMENT_TYPE)
    resolved = preview(admin_client, template["id"], order_id).json()
    line = find_blocks(resolved, "grid", "table")[0]["rows"][0]
    assert "EUR\u00a050.00" in line
    total = find_blocks(resolved, "post_grid", "totals")[0]["rows"][-1]
    assert (total["label"], total["value"]) == ("Grand total (EUR)", "EUR\u00a060.00")
    assert "£" not in str(resolved["sections"])
