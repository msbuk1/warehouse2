"""Sales invoice PDF tests (feature 17 slice: invoice PDF via the document designer).

Covers the seeded ``sales_invoice`` template and catalogue, real invoice data
assembly (totals, mixed-rate VAT summary, decrypted bank details, missing
data), the generation endpoint (stored attachment + audit), template
rejection, permissions, sample data and the 20261226_0054 migration round
trip.
"""

from __future__ import annotations

import hashlib
import os
import re
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.field_crypto import FieldCipher
from app.domains.documents.fields import SEED_TEMPLATES
from app.domains.documents.services import DocumentDesignService
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.banking.services import BankAccountService
from app.domains.finance.ledger.models import Account, VatCode
from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent
from app.domains.sales.invoices.models import SalesInvoice
from app.tests.documents.test_documents import (
    create_template_ok,
    default_template,
    find_blocks,
    seeded_layout,
)
from app.tests.finance.test_banking import _make_gl_account
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    idempotency_headers,
)
from app.tests.sales.test_fulfilment import (
    acknowledge_ok,
    create_shipment_ok,
    dispatch_ok,
    stock_in,
)
from app.tests.sales.test_sales_invoices import (
    credit_line,
    inv_line,
    issue_credit_note,
    issue_invoice_ok,
    sales_world,
)
from app.tests.sales.test_sales_orders import (
    PASSWORD,
    line_payload,
    make_charge_definition,
    make_product,
    make_vat,
    standard_so,
)

_BACKEND_DIR = Path(__file__).resolve().parents[3]
_VAT_ROW = re.compile(r"^(\d+(?:\.\d+)?)%: net ([0-9,]+\.\d{2}), VAT ([0-9,]+\.\d{2})$")


def _alembic_config() -> Any:
    from alembic.config import Config

    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))
    return config


def _service(app: Any, session: Session) -> DocumentDesignService:
    settings = app.state.settings
    return DocumentDesignService(
        session,
        AttachmentStorage(settings.attachment_root),
        max_bytes=settings.attachment_max_bytes,
        max_per_record=settings.attachment_max_per_record,
        cipher=FieldCipher.from_settings(settings),
    )


def _single_invoice(
    client: TestClient,
    session: Session,
    *,
    with_charge: bool = False,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """World plus one dispatched, fully invoiced stock order (5 x £10 + VAT)."""
    w = sales_world(client, session)
    stock_in(client, w, quantity="10")
    charge_def: dict[str, Any] | None = None
    order_overrides: dict[str, Any] = {}
    if with_charge:
        charge_def = make_charge_definition(
            client,
            code="SI-FRT-001",
            basis="FLAT",
            rate="5.0000",
            vat_code_id=w["vat"]["id"],
        )
        order_overrides["charges"] = [{"charge_definition_id": charge_def["id"]}]
    order = standard_so(client, w, **order_overrides)
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    dispatched = dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    invoice = issue_invoice_ok(
        client,
        order,
        [inv_line(order, dispatched["lines"][0]["id"], "5")],
    )
    return w, order, invoice, charge_def


def _multi_rate_invoice(
    client: TestClient, session: Session
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Invoice with 20% and 5% lines plus a 5% fixed charge."""
    w = sales_world(client, session)
    vat5 = make_vat(client, code="SAL05", rate="5.0000")
    vat_output = session.execute(select(Account).where(Account.code == "2200")).scalar_one()
    vat5_row = session.get(VatCode, uuid.UUID(vat5["id"]))
    assert vat5_row is not None
    vat5_row.output_account_id = vat_output.id
    session.commit()
    reduced = make_product(
        client,
        sku="SKU-REDUCED-5",
        vat_code_id=vat5["id"],
        retail_price="40.0000",
        gross_weight_kg="1.000",
        unit_volume_m3="0.100",
    )
    link = client.post(
        "/api/v1/product-warehouses",
        json={"product_id": reduced["id"], "warehouse_id": w["warehouse"]["id"]},
        headers=idempotency_headers(),
    )
    assert link.status_code == 201, link.text
    stock_in(client, w, quantity="10")
    stock_in(client, w, quantity="10", product_id=reduced["id"])
    charge_def = make_charge_definition(
        client,
        code="SI-DEL-5",
        basis="FLAT",
        rate="100.0000",
        vat_code_id=vat5["id"],
    )
    order = standard_so(
        client,
        w,
        lines=[
            line_payload(w["product"]["id"], quantity="5"),
            line_payload(reduced["id"], quantity="2"),
        ],
        charges=[{"charge_definition_id": charge_def["id"]}],
    )
    acknowledge_ok(client, order["id"])
    shipment = create_shipment_ok(client, order["id"])[0]
    dispatched = dispatch_ok(client, shipment["id"], {"carrier": "DPD"})
    invoice_lines: list[dict[str, Any]] = []
    for index, (order_line, quantity) in enumerate(zip(order["lines"], ("5", "2"), strict=True)):
        shipment_line = next(
            line for line in dispatched["lines"] if line["sales_order_line_id"] == order_line["id"]
        )
        invoice_lines.append(inv_line(order, shipment_line["id"], quantity, line_index=index))
    invoice = issue_invoice_ok(client, order, invoice_lines)
    return w, invoice


def _parse_vat_rows(rows: list[str]) -> dict[Decimal, tuple[Decimal, Decimal]]:
    parsed: dict[Decimal, tuple[Decimal, Decimal]] = {}
    for row in rows:
        match = _VAT_ROW.fullmatch(row)
        assert match is not None, row
        parsed[Decimal(match.group(1))] = (
            Decimal(match.group(2).replace(",", "")),
            Decimal(match.group(3).replace(",", "")),
        )
    return parsed


# ---------------------------------------------------------------------------
# Totals and real-data assembly
# ---------------------------------------------------------------------------


def test_sales_invoice_data_totals_match_stored_invoice(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    w, order, invoice, charge_def = _single_invoice(admin_client, doc_session, with_charge=True)
    assert charge_def is not None
    service = _service(app, doc_session)
    data, loaded = service.invoice_data(uuid.UUID(invoice["id"]))
    assert loaded.id == uuid.UUID(invoice["id"])
    assert data["fields"]["document_number"] == invoice["document_number"]
    assert data["fields"]["invoice_type_label"] == "Invoice"
    assert data["fields"]["sales_order_number"] == order["document_number"]
    assert data["fields"]["warehouse_name"] == w["warehouse"]["name"]

    stored = doc_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert stored is not None
    doc_session.refresh(stored)
    for key in (
        "line_net_total",
        "line_vat_total",
        "charge_net_total",
        "charge_vat_total",
        "grand_total",
    ):
        assert Decimal(str(data["totals"][key])) == Decimal(str(getattr(stored, key)))
    assert Decimal(str(data["totals"]["line_net_total"])) == Decimal("50.00")
    assert Decimal(str(data["totals"]["line_vat_total"])) == Decimal("10.00")
    assert Decimal(str(data["totals"]["charge_net_total"])) == Decimal("5.00")
    assert Decimal(str(data["totals"]["charge_vat_total"])) == Decimal("1.00")
    assert Decimal(str(data["totals"]["grand_total"])) == Decimal("66.00")

    response = admin_client.get(f"/api/v1/documents/sales-invoices/{invoice['id']}/document-data")
    assert response.status_code == 200, response.text
    resolved = response.json()
    totals_blocks = find_blocks(resolved, "post_grid", "totals")
    assert totals_blocks
    totals = {row["key"]: row["value"] for row in totals_blocks[0]["rows"]}
    assert totals["line_net_total"] == "£50.00"
    assert totals["grand_total"] == "£66.00"


def test_sales_invoice_vat_by_rate_summary_multi_rate(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    _w, invoice = _multi_rate_invoice(admin_client, doc_session)
    service = _service(app, doc_session)
    data, _loaded = service.invoice_data(uuid.UUID(invoice["id"]))
    summary = data["fields"]["vat_by_rate_summary"]
    rows = summary.split("\n")
    assert rows == [
        "20%: net 50.00, VAT 10.00",
        "5%: net 180.00, VAT 9.00",
    ]
    parsed = _parse_vat_rows(rows)
    assert parsed[Decimal("20")] == (Decimal("50.00"), Decimal("10.00"))
    assert parsed[Decimal("5")] == (Decimal("180.00"), Decimal("9.00"))

    stored = doc_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert stored is not None
    doc_session.refresh(stored)
    stored_vat = Decimal(str(stored.line_vat_total)) + Decimal(str(stored.charge_vat_total))
    assert sum(vat for _net, vat in parsed.values()) == stored_vat
    assert stored_vat == Decimal("19.00")


# ---------------------------------------------------------------------------
# Bank details
# ---------------------------------------------------------------------------


def _bank_account(session: Session, app: Any, name: str, gl_code: str, number: str) -> BankAccount:
    gl = session.execute(select(Account).where(Account.code == gl_code)).scalar_one()
    account = BankAccountService(session, FieldCipher.from_settings(app.state.settings)).create(
        actor="admin", name=name, gl_account_id=gl.id, account_number=number, sort_code="123456"
    )
    session.commit()
    return account


def _patch_profile(client: TestClient, **fields: Any) -> Any:
    url = "/api/v1/documents/company-profile"
    etag = client.get(url).headers["etag"]
    return client.patch(url, json=fields, headers={**idempotency_headers(), "If-Match": etag})


def test_DOC_40_only_the_chosen_bank_account_prints_on_invoices(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    _make_gl_account(doc_session, "1015", "Second bank")
    chosen = _bank_account(doc_session, app, "Internal name", "1100", "12345678")
    _bank_account(doc_session, app, "Savings", "1015", "87654321")
    url = f"/api/v1/documents/sales-invoices/{invoice['id']}"

    def bank_details(invoice_id: str = invoice["id"]) -> str:
        response = admin_client.get(f"/api/v1/documents/sales-invoices/{invoice_id}/document-data")
        assert response.status_code == 200, response.text
        assert "87654321" not in response.text
        value: str = next(
            block["value"]
            for block in response.json()["sections"]["document_footer"]
            if block.get("field") == "bank_details"
        )
        return value

    # Nothing prints until an account is chosen.
    assert bank_details() == ""
    response = _patch_profile(
        admin_client, company_name="Example Trading Ltd", invoice_bank_account_id=str(chosen.id)
    )
    assert response.status_code == 200, response.text
    # The company is the account holder; our own name for the account stays private.
    assert bank_details() == "Example Trading Ltd\nSort code: 12-34-56\nAccount: 12345678"
    event = doc_session.execute(
        select(AuditEvent)
        .where(AuditEvent.action == "document.profile_updated")
        .order_by(AuditEvent.id.desc())
        .limit(1)
    ).scalar_one()
    after: Any = event.after_values
    assert after["invoice_bank_account_id"] == str(chosen.id)

    # A credit note asks for no payment.
    note = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "1")])
    assert note.status_code == 201, note.text
    assert bank_details(note.json()["id"]) == ""

    # A closed account must not go out on an invoice.
    chosen.is_active = False
    doc_session.commit()
    refused = admin_client.post(f"{url}/document.pdf", json={})
    assert refused.status_code == 409, refused.text
    assert "bank_account_inactive" in refused.text
    assert _patch_profile(admin_client, invoice_bank_account_id=None).status_code == 200
    assert admin_client.post(f"{url}/document.pdf", json={}).status_code == 200
    for unusable in (str(chosen.id), str(uuid.uuid4())):
        response = _patch_profile(admin_client, invoice_bank_account_id=unusable)
        assert response.status_code == 422, response.text


def test_DOC_41_choosing_the_bank_account_needs_the_reveal_permission(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine, app: Any
) -> None:
    account = _bank_account(doc_session, app, "Invoice Bank", "1100", "12345678")
    create_user(
        doc_session,
        login="designer41",
        password=PASSWORD,
        permission_codes=["documents:design:edit", "accounting:bank:view"],
    )
    sign_in(admin_client, platform_engine, "designer41", PASSWORD)
    refused = _patch_profile(admin_client, invoice_bank_account_id=str(account.id))
    assert refused.status_code == 403, refused.text
    # The rest of the profile still saves, with the setting left as it was.
    saved = _patch_profile(admin_client, city="Exampleton", invoice_bank_account_id=None)
    assert saved.status_code == 200, saved.text


def test_sales_invoice_no_bank_accounts_empty_details_still_renders(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    assert doc_session.execute(select(BankAccount)).scalars().all() == []
    service = _service(app, doc_session)
    data, _loaded = service.invoice_data(uuid.UUID(invoice["id"]))
    assert data["fields"]["bank_details"] == ""
    response = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf", json={}
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")


# ---------------------------------------------------------------------------
# Missing data
# ---------------------------------------------------------------------------


def test_sales_invoice_missing_customer_address_and_no_charges_still_renders(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    w = sales_world(admin_client, doc_session)
    stock_in(admin_client, w, quantity="10")
    bare = create_customer(
        admin_client,
        code="CUS-BARE",
        name="Bare Address Customer",
        credit_limit="100000.0000",
        payment_term_id=w["term"]["id"],
        vat_code_id=w["vat"]["id"],
    )
    order = standard_so(admin_client, w, customer_id=bare["id"])
    acknowledge_ok(admin_client, order["id"])
    shipment = create_shipment_ok(admin_client, order["id"])[0]
    dispatched = dispatch_ok(admin_client, shipment["id"], {"carrier": "DPD"})
    invoice = issue_invoice_ok(
        admin_client, order, [inv_line(order, dispatched["lines"][0]["id"], "5")]
    )

    stored = doc_session.get(SalesInvoice, uuid.UUID(invoice["id"]))
    assert stored is not None
    doc_session.refresh(stored)
    assert stored.customer_address_line1 is None
    assert stored.customer_address_line2 is None
    assert stored.customer_city is None
    assert stored.customer_county is None
    assert stored.customer_postcode is None
    assert stored.customer_country_code is None
    assert stored.charges == []

    service = _service(app, doc_session)
    data, _loaded = service.invoice_data(uuid.UUID(invoice["id"]))
    assert data["fields"]["customer_address_line1"] is None
    assert data["fields"]["bank_details"] == ""
    assert data["fields"]["vat_by_rate_summary"] == "20%: net 50.00, VAT 10.00"

    response = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf", json={}
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")


# ---------------------------------------------------------------------------
# Endpoint behaviour
# ---------------------------------------------------------------------------


def test_sales_invoice_pdf_endpoint_generates_and_stores(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    default = default_template(admin_client, "sales_invoice")

    response = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf", json={}
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"] == (
        f'attachment; filename="{invoice["document_number"]}.pdf"'
    )

    doc_session.expire_all()
    attachments = list(
        doc_session.execute(
            select(Attachment).where(
                Attachment.record_type == "sales_invoice",
                Attachment.record_id == uuid.UUID(invoice["id"]),
            )
        )
        .scalars()
        .all()
    )
    assert len(attachments) == 1
    attachment = attachments[0]
    assert attachment.original_filename == f"{invoice['document_number']}.pdf"
    assert attachment.mime_type == "application/pdf"
    storage = AttachmentStorage(app.state.settings.attachment_root)
    stored_bytes = storage.read(attachment.sha256)
    assert hashlib.sha256(stored_bytes).hexdigest() == attachment.sha256
    assert stored_bytes.startswith(b"%PDF")

    audit = (
        doc_session.execute(
            select(AuditEvent).where(
                AuditEvent.action == "document.pdf_generated",
                AuditEvent.entity_type == "SALES_INVOICE",
                AuditEvent.entity_id == invoice["id"],
            )
        )
        .scalars()
        .all()
    )
    assert len(audit) == 1
    after = audit[0].after_values or {}
    assert after["template_id"] == default["id"]
    assert after["template_version"] == default["version"]
    assert after["sha256"] == attachment.sha256
    assert after["filename"] == f"{invoice['document_number']}.pdf"

    listed = admin_client.get(f"/api/v1/records/sales_invoice/{invoice['id']}/attachments")
    assert listed.status_code == 200, listed.text
    filenames = [row["original_filename"] for row in listed.json()["data"]]
    assert f"{invoice['document_number']}.pdf" in filenames

    data_response = admin_client.get(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document-data"
    )
    assert data_response.status_code == 200, data_response.text
    resolved = data_response.json()
    assert resolved["sample"] is False
    assert resolved["document_type"] == "sales_invoice"
    assert resolved["template_id"] == default["id"]


def test_sales_credit_note_pdf_uses_credit_note_label(
    admin_client: TestClient, doc_session: Session
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    credit_response = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "2")])
    assert credit_response.status_code == 201, credit_response.text
    credit = credit_response.json()

    data_response = admin_client.get(
        f"/api/v1/documents/sales-invoices/{credit['id']}/document-data"
    )
    assert data_response.status_code == 200, data_response.text
    resolved = data_response.json()
    title_blocks = [
        block
        for block in resolved["sections"]["document_header"]
        if block.get("field") == "invoice_type_label"
    ]
    assert title_blocks and title_blocks[0]["value"] == "Credit note"

    pdf = admin_client.post(
        f"/api/v1/documents/sales-invoices/{credit['id']}/document.pdf", json={}
    )
    assert pdf.status_code == 200, pdf.text
    assert pdf.content.startswith(b"%PDF")
    assert credit["document_number"] in pdf.headers["content-disposition"]


# What asks the customer for payment, so only an invoice that is owed prints it.
_PAYMENT_FIELDS = {
    "due_date",
    "payment_term_code",
    "payment_request",
    "invoice_terms",
    "payment_note",
    "bank_details",
}


def _printed(client: TestClient, invoice_id: str) -> dict[str, str]:
    """Each field that prints on the default layout, inside columns or not."""
    response = client.get(f"/api/v1/documents/sales-invoices/{invoice_id}/document-data")
    assert response.status_code == 200, response.text
    blocks = [block for section in response.json()["sections"].values() for block in section]
    blocks += [inner for block in blocks for inner in block.get("blocks", [])]
    return {
        block["field"]: block["value"]
        for block in blocks
        if block["kind"] == "field" and block.get("visible", True)
    }


def test_DOC_39_invoice_uses_the_shared_layout_and_says_when_to_pay(
    admin_client: TestClient, doc_session: Session
) -> None:
    _w, order, invoice, _charge = _single_invoice(admin_client, doc_session)
    assert _patch_profile(admin_client, phone="01632 960000").status_code == 200
    printed = _printed(admin_client, invoice["id"])
    assert printed["invoice_type_label"] == "Invoice"
    assert printed["sales_order_number"] == order["document_number"]
    assert printed["payment_request"] == (
        f"Please pay by {printed['due_date']}, quoting invoice number {invoice['document_number']}."
    )
    assert printed["contact_line"].endswith("quoting the invoice number.")
    # A live invoice does not state that it is issued.
    assert "status_label" not in printed and "original_invoice_number" not in printed

    shared = seeded_layout(admin_client, "sales_order_acknowledgement")["sections"]
    layout = seeded_layout(admin_client, "sales_invoice")["sections"]
    for section in ("page_header", "grid", "page_footer"):
        assert layout[section] == shared[section]


def test_DOC_39_credit_note_names_its_invoice_and_asks_for_no_payment(
    admin_client: TestClient, doc_session: Session
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    profile = {
        "phone": "01632 960000",
        "invoice_terms": "Payment within 30 days.",
        "payment_note": "Pay at example.com/pay",
    }
    assert _patch_profile(admin_client, **profile).status_code == 200
    note = issue_credit_note(admin_client, invoice["id"], [credit_line(invoice, "2")])
    assert note.status_code == 201, note.text
    printed = _printed(admin_client, note.json()["id"])
    assert printed["invoice_type_label"] == "Credit note"
    assert printed["original_invoice_number"] == invoice["document_number"]
    assert printed["contact_line"].endswith("quoting the credit note number.")
    assert not _PAYMENT_FIELDS & printed.keys()


@pytest.mark.parametrize(
    ("status", "is_owed"),
    [("PARTIALLY_PAID", True), ("PAID", False), ("WRITTEN_OFF", False), ("VOID", False)],
)
def test_DOC_39_only_an_owed_invoice_prints_payment_details(
    admin_client: TestClient,
    doc_session: Session,
    app: Any,
    platform_engine: Engine,
    status: str,
    is_owed: bool,
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    account = _bank_account(doc_session, app, "Main", "1100", "12345678")
    saved = _patch_profile(
        admin_client,
        invoice_bank_account_id=str(account.id),
        invoice_terms="Payment within 30 days.",
        payment_note="Pay at example.com/pay",
    )
    assert saved.status_code == 200, saved.text
    assert _printed(admin_client, invoice["id"]).keys() >= _PAYMENT_FIELDS

    stored = doc_session.get_one(SalesInvoice, uuid.UUID(invoice["id"]))
    with doc_session.no_autoflush:
        # Only the printed text is under test, so the status is never saved.
        stored.status = status
        service = _service(app, doc_session)
        data, _loaded = service.invoice_data(stored.id)
        template = service.resolve_template("sales_invoice", customer_id=stored.customer_id)
        resolved = service.resolve(template, data, sample=False)
    printed = {
        block["field"]: block["value"]
        for section in resolved["sections"].values()
        for outer in section
        for block in [outer, *outer.get("blocks", [])]
        if block["kind"] == "field" and block.get("visible", True)
    }
    assert printed.keys() & _PAYMENT_FIELDS == (_PAYMENT_FIELDS if is_owed else set())
    # A customised template cannot ask for it either.
    assert is_owed or not any(data["fields"].get(name) for name in _PAYMENT_FIELDS)
    assert printed["status_label"] == stored.status_label
    doc_session.rollback()


def test_DOC_44_terms_and_other_ways_to_pay_print_above_the_bank_details(
    admin_client: TestClient,
) -> None:
    footer = seeded_layout(admin_client, "sales_invoice")["sections"]["document_footer"]
    order = [block["field"] for block in footer if block["type"] == "field"]
    assert order == [
        "payment_request",
        "invoice_terms",
        "payment_note",
        "bank_details",
        "contact_line",
    ]


def test_DOC_44_invoice_prints_its_terms_customer_vat_number_and_other_ways_to_pay(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    # Nothing is promised or claimed until the company has written it.
    names = {"customer_vat_number", "payment_note", "invoice_terms"}
    assert not names & _printed(admin_client, invoice["id"]).keys()
    with platform_engine.begin() as connection:
        connection.execute(text("UPDATE customer SET vat_registration_number = 'GB 000 0000 00'"))
    note = {"payment_note": "Pay at example.com/pay"}
    saved = _patch_profile(admin_client, invoice_terms="Payment within 30 days.", **note)
    assert saved.status_code == 200, saved.text
    printed = _printed(admin_client, invoice["id"])
    assert printed["customer_vat_number"] == "GB 000 0000 00"
    assert printed["payment_note"] == "Pay at example.com/pay"
    assert printed["invoice_terms"] == "Payment within 30 days."

    # Changing where customers pay needs the same permission as the bank account.
    create_user(
        doc_session,
        login="designer44",
        password=PASSWORD,
        permission_codes=["documents:design:edit"],
    )
    sign_in(admin_client, platform_engine, "designer44", PASSWORD)
    refused = _patch_profile(admin_client, payment_note="Pay at example.com/other")
    assert refused.status_code == 403, refused.text
    # The rest still saves when the note is sent unchanged.
    saved = _patch_profile(admin_client, invoice_terms="Payment within 14 days.", **note)
    assert saved.status_code == 200, saved.text


def test_sales_invoice_pdf_requires_sales_invoice_view(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    create_user(
        doc_session,
        login="noinvoiceview",
        password=PASSWORD,
        permission_codes=["dashboard:view"],
    )
    sign_in(admin_client, platform_engine, "noinvoiceview", PASSWORD)
    denied_pdf = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf", json={}
    )
    assert denied_pdf.status_code == 403, denied_pdf.text
    denied_data = admin_client.get(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document-data"
    )
    assert denied_data.status_code == 403, denied_data.text


def test_sales_invoice_pdf_rejects_wrong_type_and_inactive_template(
    admin_client: TestClient, doc_session: Session
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    putaway_default = default_template(admin_client, "putaway_label")
    inactive = create_template_ok(
        admin_client, "sales_invoice", "Inactive Invoice", is_active=False
    )
    assert inactive["is_active"] is False

    wrong = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf",
        json={"template_id": putaway_default["id"]},
    )
    assert wrong.status_code == 422, wrong.text
    inactive_response = admin_client.post(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document.pdf",
        json={"template_id": inactive["id"]},
    )
    assert inactive_response.status_code == 422, inactive_response.text
    data_wrong = admin_client.get(
        f"/api/v1/documents/sales-invoices/{invoice['id']}/document-data",
        params={"template_id": putaway_default["id"]},
    )
    assert data_wrong.status_code == 422, data_wrong.text


# ---------------------------------------------------------------------------
# Designer canvas / sample data
# ---------------------------------------------------------------------------


def test_sales_invoice_sample_data_resolves_through_seed_template(
    admin_client: TestClient, doc_session: Session
) -> None:
    template = default_template(admin_client, "sales_invoice")
    response = admin_client.get(f"/api/v1/documents/templates/{template['id']}/preview-data")
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["sample"] is True
    assert resolved["document_type"] == "sales_invoice"
    grid_tables = find_blocks(resolved, "grid", "table")
    assert grid_tables and len(grid_tables[0]["rows"]) == 2
    tables = find_blocks(resolved, "post_grid", "table")
    summary = next(table for table in tables if table["source"] == "vat_summary")
    assert [row[0] for row in summary["rows"]] == ["20%", "5%"]
    footer_fields = {
        block["field"]: block["value"]
        for block in resolved["sections"]["document_footer"]
        if block.get("kind") == "field"
    }
    assert footer_fields["bank_details"].startswith("Example Bank")
    assert footer_fields["bank_details"].count("\n") >= 2


def test_sales_invoice_preview_data_with_real_record(
    admin_client: TestClient, doc_session: Session
) -> None:
    _w, _order, invoice, _charge = _single_invoice(admin_client, doc_session)
    template = default_template(admin_client, "sales_invoice")
    response = admin_client.get(
        f"/api/v1/documents/templates/{template['id']}/preview-data",
        params={"record_id": invoice["id"]},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["sample"] is False
    header = {
        block.get("field"): block.get("value")
        for block in resolved["sections"]["document_header"]
        if block.get("kind") == "field"
    }
    assert header["document_number"] == invoice["document_number"]
    assert header["invoice_type_label"] == "Invoice"
    footer_fields = {
        block.get("field"): block.get("value")
        for block in resolved["sections"]["document_footer"]
        if block.get("kind") == "field"
    }
    assert footer_fields["bank_details"] == ""


# ---------------------------------------------------------------------------
# Migration 20261226_0054
# ---------------------------------------------------------------------------


def test_migration_0054_sales_invoice_template_round_trip(
    test_database_url: str, platform_engine: Engine
) -> None:
    from alembic import command

    _ = platform_engine
    config = _alembic_config()
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    seed = next(s for s in SEED_TEMPLATES if s.document_type == "sales_invoice")
    try:
        command.downgrade(config, "20261226_0053")
        with engine.connect() as connection:
            remaining = connection.execute(
                text("SELECT COUNT(*) FROM document_template WHERE document_type = 'sales_invoice'")
            ).scalar_one()
        assert remaining == 0
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO document_template "
                    "(id, document_type, name, is_default, is_active, "
                    "page_width_mm, page_height_mm, margin_mm, layout, "
                    "created_by, updated_by) "
                    "VALUES (gen_random_uuid(), 'sales_invoice', 'Blocked', "
                    "false, true, 210, 297, 10, '{}'::jsonb, 'test', 'test')"
                )
            )

        command.upgrade(config, "head")
        with engine.connect() as connection:
            stored = connection.execute(
                text(
                    "SELECT name, is_default, is_active, page_width_mm, "
                    "page_height_mm, margin_mm, layout "
                    "FROM document_template WHERE id = :id"
                ),
                {"id": seed.id},
            ).one()
        assert stored[0] == seed.name
        assert stored[1] is True
        assert stored[2] is True
        assert Decimal(str(stored[3])) == seed.page_width_mm
        assert Decimal(str(stored[4])) == seed.page_height_mm
        assert Decimal(str(stored[5])) == seed.margin_mm
        assert stored[6] == seed.layout

        command.downgrade(config, "20261226_0053")
        with engine.connect() as connection:
            after_down = connection.execute(
                text("SELECT COUNT(*) FROM document_template WHERE document_type = 'sales_invoice'")
            ).scalar_one()
        assert after_down == 0

        command.upgrade(config, "head")
        with engine.connect() as connection:
            after_up = connection.execute(
                text(
                    "SELECT COUNT(*) FROM document_template "
                    "WHERE id = :id AND document_type = 'sales_invoice'"
                ),
                {"id": seed.id},
            ).scalar_one()
        assert after_up == 1
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
