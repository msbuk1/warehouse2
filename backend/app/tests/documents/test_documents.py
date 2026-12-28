"""Document designer tests (feature 28: DOC-01..07, tests DOC-01..DOC-17).

Covers the singleton profile and logo, template defaults/validation, seeded
defaults, single-formatter render data, stored purchase-order PDFs,
inactive/wrong-type rejection, download-only putaway PDFs, sample
previews, permissions, no-DELETE, and the party-override connection model
(explicit → party default → global default).
"""

from __future__ import annotations

import base64
import copy
import hashlib
import uuid
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.documents.models import DocumentLogo, DocumentTemplate
from app.domains.platform.attachments.models import Attachment
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import (
    create_customer,
    create_location,
    create_warehouse,
    idempotency_headers,
)
from app.tests.purchasing.test_purchase_orders import (
    get_po,
    make_charge_definition,
    make_supplier,
    standard_po,
    world,
)

PASSWORD = "doc-test-password-123"

PNG_1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="
)
PNG_2 = PNG_1 + b"second-version"

_PAGE_SIZES = {
    "purchase_order": ("210", "297", "10"),
    "sales_order_acknowledgement": ("210", "297", "10"),
    "sales_invoice": ("210", "297", "10"),
    "putaway_label": ("50", "30", "3"),
    "package_label": ("102", "152", "10"),
}

DOC_TYPES = tuple(_PAGE_SIZES)


def templates(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    response = client.get("/api/v1/documents/templates", params=params)
    assert response.status_code == 200, response.text
    return list(response.json())


def default_template(client: TestClient, document_type: str) -> dict[str, Any]:
    for row in templates(client, document_type=document_type):
        if row["is_default"] and row["is_active"]:
            return row
    raise AssertionError(f"no active default for {document_type}")


def seeded_layout(client: TestClient, document_type: str) -> dict[str, Any]:
    return copy.deepcopy(default_template(client, document_type)["layout"])


def create_template(
    client: TestClient,
    document_type: str,
    name: str,
    layout: dict[str, Any] | None = None,
    **extra: Any,
) -> Any:
    width, height, margin = _PAGE_SIZES[document_type]
    payload: dict[str, Any] = {
        "document_type": document_type,
        "name": name,
        "page_width_mm": extra.pop("page_width_mm", width),
        "page_height_mm": extra.pop("page_height_mm", height),
        "margin_mm": extra.pop("margin_mm", margin),
        "layout": layout if layout is not None else seeded_layout(client, document_type),
    }
    payload.update(extra)
    return client.post("/api/v1/documents/templates", json=payload, headers=idempotency_headers())


def create_template_ok(
    client: TestClient, document_type: str, name: str, **extra: Any
) -> dict[str, Any]:
    layout = extra.pop("layout", None)
    response = create_template(client, document_type, name, layout=layout, **extra)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def template_command(client: TestClient, template_id: str, command: str) -> Any:
    return client.post(
        f"/api/v1/documents/templates/{template_id}/{command}",
        json={},
        headers=idempotency_headers(),
    )


def command_ok(client: TestClient, template_id: str, command: str) -> dict[str, Any]:
    response = template_command(client, template_id, command)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def patch_template_ok(
    client: TestClient, template_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    current = client.get(f"/api/v1/documents/templates/{template_id}")
    assert current.status_code == 200, current.text
    headers = idempotency_headers()
    headers["If-Match"] = f'"{current.json()["version"]}"'
    response = client.patch(
        f"/api/v1/documents/templates/{template_id}", json=payload, headers=headers
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def find_blocks(resolved: dict[str, Any], section: str, kind: str) -> list[dict[str, Any]]:
    return [b for b in resolved["sections"][section] if b.get("kind") == kind]


# ---------------------------------------------------------------------------
# DOC-01 profile singleton
# ---------------------------------------------------------------------------


def test_DOC_01_company_profile_singleton_and_update(admin_client: TestClient) -> None:
    response = admin_client.get("/api/v1/documents/company-profile")
    assert response.status_code == 200, response.text
    profile = response.json()
    assert profile["id"] == 1
    assert profile["company_name"] == ""
    assert profile["version"] == 1
    assert profile["has_logo"] is False

    headers = idempotency_headers()
    headers["If-Match"] = '"1"'
    patched = admin_client.patch(
        "/api/v1/documents/company-profile",
        json={"company_name": "Example Co", "country_code": "gb", "city": "Leeds"},
        headers=headers,
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["company_name"] == "Example Co"
    assert body["country_code"] == "GB"
    assert body["version"] == 2
    assert patched.headers["etag"] == '"2"'

    stale_headers = idempotency_headers()
    stale_headers["If-Match"] = '"1"'
    stale = admin_client.patch(
        "/api/v1/documents/company-profile",
        json={"company_name": "Stale Co"},
        headers=stale_headers,
    )
    assert stale.status_code == 409, stale.text

    no_match = admin_client.patch(
        "/api/v1/documents/company-profile",
        json={"company_name": "No Match Co"},
        headers=idempotency_headers(),
    )
    assert no_match.status_code == 409, no_match.text

    bad_country_headers = idempotency_headers()
    bad_country_headers["If-Match"] = '"2"'
    bad = admin_client.patch(
        "/api/v1/documents/company-profile",
        json={"country_code": "GBR"},
        headers=bad_country_headers,
    )
    assert bad.status_code == 422, bad.text


# ---------------------------------------------------------------------------
# DOC-02 logo
# ---------------------------------------------------------------------------


def test_DOC_02_logo_upload_png_ok_svg_rejected_and_replace(
    admin_client: TestClient, doc_session: Session, client: TestClient
) -> None:
    uploaded = admin_client.post(
        "/api/v1/documents/company-profile/logo",
        files={"file": ("logo.png", PNG_1, "image/png")},
        headers=idempotency_headers(),
    )
    assert uploaded.status_code == 200, uploaded.text
    body = uploaded.json()
    assert body["has_logo"] is True
    assert body["logo"]["sha256"] == hashlib.sha256(PNG_1).hexdigest()
    assert body["logo"]["filename"] == "logo.png"
    first_logo_id = body["logo_id"]

    rejected = admin_client.post(
        "/api/v1/documents/company-profile/logo",
        files={"file": ("logo.svg", b"<svg></svg>", "image/svg+xml")},
        headers=idempotency_headers(),
    )
    assert rejected.status_code == 422, rejected.text

    replaced = admin_client.post(
        "/api/v1/documents/company-profile/logo",
        files={"file": ("logo-v2.png", PNG_2, "image/png")},
        headers=idempotency_headers(),
    )
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["logo_id"] != first_logo_id
    logo_rows = doc_session.execute(select(func.count()).select_from(DocumentLogo)).scalar_one()
    assert logo_rows == 2

    unauthenticated = client.get("/api/v1/documents/company-profile/logo/content")
    assert unauthenticated.status_code == 401, unauthenticated.text

    content = admin_client.get("/api/v1/documents/company-profile/logo/content")
    assert content.status_code == 200, content.text
    assert content.content == PNG_2
    assert content.headers["content-type"] == "image/png"


# ---------------------------------------------------------------------------
# DOC-03 template defaults
# ---------------------------------------------------------------------------


def test_DOC_03_template_crud_default_uniqueness(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)

    seeded = default_template(admin_client, "purchase_order")
    extra = create_template_ok(admin_client, "purchase_order", "Extra PO")
    assert extra["is_default"] is False

    promoted = command_ok(admin_client, extra["id"], "set-default")
    assert promoted["is_default"] is True
    rows = templates(admin_client, document_type="purchase_order")
    by_id = {row["id"]: row for row in rows}
    assert by_id[seeded["id"]]["is_default"] is False
    assert by_id[extra["id"]]["is_default"] is True

    duplicate = create_template(admin_client, "purchase_order", "Extra PO")
    assert duplicate.status_code == 409, duplicate.text

    renamed = patch_template_ok(admin_client, extra["id"], {"name": "Extra PO Renamed"})
    assert renamed["name"] == "Extra PO Renamed"
    assert renamed["version"] > extra["version"]

    layout_copy = seeded_layout(admin_client, "purchase_order")
    deactivated = command_ok(admin_client, extra["id"], "deactivate")
    assert deactivated["is_active"] is False
    assert deactivated["is_default"] is False

    missing = admin_client.get(f"/api/v1/documents/purchase-orders/{po['id']}/document-data")
    assert missing.status_code == 422, missing.text
    assert "No default" in missing.text

    created = create_template_ok(
        admin_client, "purchase_order", "Replacement PO", layout=layout_copy
    )
    assert created["is_default"] is True


# ---------------------------------------------------------------------------
# DOC-04 validation
# ---------------------------------------------------------------------------


def test_DOC_04_template_validation_rejects_unknown_field_block_and_table_in_page_header(
    admin_client: TestClient,
) -> None:
    layout = seeded_layout(admin_client, "purchase_order")
    layout["sections"]["pre_grid"].append({"type": "field", "field": "nope_field"})
    response = create_template(admin_client, "purchase_order", "Bad Field PO", layout=layout)
    assert response.status_code == 422, response.text
    detail_text = response.text
    assert "sections.pre_grid" in detail_text
    assert "nope_field" in detail_text

    layout2 = seeded_layout(admin_client, "purchase_order")
    layout2["sections"]["page_header"].append(
        {
            "type": "table",
            "source": "lines",
            "columns": [{"field": "product_sku", "width_pct": 100}],
        }
    )
    response2 = create_template(admin_client, "purchase_order", "Bad Header PO", layout=layout2)
    assert response2.status_code == 422, response2.text
    assert "sections.page_header" in response2.text

    layout3 = seeded_layout(admin_client, "purchase_order")
    layout3["sections"]["grid"].append(
        {
            "type": "table",
            "source": "charges",
            "columns": [{"field": "definition_name", "width_pct": 100}],
        }
    )
    response3 = create_template(admin_client, "purchase_order", "Bad Grid PO", layout=layout3)
    assert response3.status_code == 422, response3.text
    assert "sections.grid" in response3.text


def test_DOC_05_seeded_default_templates_exist_for_all_types(
    admin_client: TestClient, doc_session: Session
) -> None:
    rows = doc_session.execute(select(DocumentTemplate)).scalars().all()
    assert len(rows) == len(DOC_TYPES)
    seeded_types = {row.document_type for row in rows}
    assert seeded_types == set(DOC_TYPES)
    for row in rows:
        assert row.is_default is True
        assert row.is_active is True
        assert row.supplier_id is None
        assert row.customer_id is None
        sections_any: Any = row.layout["sections"]
        assert bool(sections_any["document_header"] or sections_any["pre_grid"])

    for document_type in DOC_TYPES:
        active = admin_client.get(
            "/api/v1/documents/templates/active", params={"document_type": document_type}
        )
        assert active.status_code == 200, active.text
        defaults = [r for r in active.json() if r["is_default"]]
        assert len(defaults) == 1, (document_type, active.json())

    putaway = default_template(admin_client, "putaway_label")
    assert str(putaway["page_width_mm"]).startswith("50")
    assert str(putaway["page_height_mm"]).startswith("30")


# ---------------------------------------------------------------------------
# DOC-06 render-data formatting
# ---------------------------------------------------------------------------


def test_DOC_06_po_render_data_formatting(admin_client: TestClient) -> None:
    w = world(admin_client)
    definition = make_charge_definition(admin_client, code="DOC-FRT", vat_code_id=w["vat"]["id"])
    po = standard_po(
        admin_client,
        w,
        charges=[{"charge_definition_id": definition["id"]}],
    )
    detail = get_po(admin_client, po["id"])
    expected = detail["lines"][0]["expected_date"]

    layout = seeded_layout(admin_client, "purchase_order")
    for column in layout["sections"]["grid"][0]["columns"]:
        if column["field"] == "unit_cost":
            column["format"] = "plain_2dp"
        if column["field"] == "quantity":
            column["format"] = "fixed_2"
    layout["sections"]["grid"][0]["columns"].append(
        {"field": "discount_percent", "width_pct": 8, "format": "pct_1dp", "align": "right"}
    )
    custom = create_template_ok(admin_client, "purchase_order", "Formatting PO", layout=layout)

    response = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po['id']}/document-data",
        params={"template_id": custom["id"]},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["sample"] is False
    assert resolved["document_type"] == "purchase_order"
    assert resolved["template_id"] == custom["id"]

    grid_table = find_blocks(resolved, "grid", "table")[0]
    fields = [c["field"] for c in grid_table["columns"]]
    row = grid_table["rows"][0]
    values = dict(zip(fields, row, strict=True))
    assert values["unit_cost"] == "10.00"
    assert values["quantity"] == "5.00"
    assert values["discount_percent"] == "0.0%"
    assert values["net_amount"] == "£50.00"
    assert values["vat_amount"] == "£10.00"
    year, month, day = expected.split("-")
    month_names = [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
    ]
    assert values["expected_date"] == f"{int(day)} {month_names[int(month) - 1]} {year}"

    charges_tables = find_blocks(resolved, "post_grid", "table")
    assert charges_tables
    charge_fields = [c["field"] for c in charges_tables[0]["columns"]]
    charge_values = dict(zip(charge_fields, charges_tables[0]["rows"][0], strict=True))
    assert charge_values["definition_name"] == definition["name"] if "name" in definition else True
    assert charge_values["effective_amount"] == "£5.00"

    totals_blocks = find_blocks(resolved, "post_grid", "totals")
    assert totals_blocks
    totals = {r["key"]: r["value"] for r in totals_blocks[0]["rows"]}
    assert totals["line_net_total"] == "£50.00"
    assert totals["grand_total"] == "£66.00"


# ---------------------------------------------------------------------------
# DOC-07 stored PO PDF
# ---------------------------------------------------------------------------


def test_DOC_07_po_pdf_generated_and_stored_on_po(
    admin_client: TestClient, doc_session: Session, app: Any
) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    default = default_template(admin_client, "purchase_order")

    response = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf", json={}
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")
    assert response.headers["content-type"] == "application/pdf"
    assert po["document_number"] in response.headers["content-disposition"]

    attachments = list(
        doc_session.execute(
            select(Attachment).where(
                Attachment.record_type == "purchase_order",
                Attachment.record_id == uuid.UUID(po["id"]),
            )
        )
        .scalars()
        .all()
    )
    assert len(attachments) == 1
    attachment = attachments[0]
    assert attachment.original_filename == f"{po['document_number']}.pdf"
    assert attachment.mime_type == "application/pdf"

    storage = AttachmentStorage(app.state.settings.attachment_root)
    stored = storage.read(attachment.sha256)
    assert hashlib.sha256(stored).hexdigest() == attachment.sha256

    listed = admin_client.get(f"/api/v1/records/purchase_order/{po['id']}/attachments")
    assert listed.status_code == 200, listed.text
    listed_names = [row["original_filename"] for row in listed.json()["data"]]
    assert f"{po['document_number']}.pdf" in listed_names

    audit = (
        doc_session.execute(select(AuditEvent).where(AuditEvent.action == "document.pdf_generated"))
        .scalars()
        .all()
    )
    assert len(audit) == 1
    after_any: Any = audit[0].after_values
    after: dict[str, Any] = after_any or {}
    assert after["template_id"] == default["id"]
    assert after["template_version"] == default["version"]
    assert after["sha256"] == attachment.sha256

    # Generated PDFs bypass the manual per-record cap (internal bypass).
    app.state.settings.attachment_max_per_record = 1
    again = admin_client.post(f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf", json={})
    assert again.status_code == 200, again.text
    assert again.content.startswith(b"%PDF")


# ---------------------------------------------------------------------------
# DOC-08 inactive / wrong-type templates
# ---------------------------------------------------------------------------


def test_DOC_08_pdf_rejects_inactive_or_wrong_type_template(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    putaway_default = default_template(admin_client, "putaway_label")
    inactive = create_template_ok(admin_client, "purchase_order", "Inactive PO", is_active=False)
    assert inactive["is_active"] is False

    wrong_type = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": putaway_default["id"]},
    )
    assert wrong_type.status_code == 422, wrong_type.text

    inactive_response = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": inactive["id"]},
    )
    assert inactive_response.status_code == 422, inactive_response.text

    data_wrong = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po['id']}/document-data",
        params={"template_id": putaway_default["id"]},
    )
    assert data_wrong.status_code == 422, data_wrong.text


# ---------------------------------------------------------------------------
# DOC-09 putaway label download-only
# ---------------------------------------------------------------------------


def test_DOC_09_putaway_label_pdf_download_not_stored(
    admin_client: TestClient, doc_session: Session
) -> None:
    warehouse = create_warehouse(admin_client, code="DOC-WH")
    location = create_location(
        admin_client, warehouse_id=warehouse["id"], code="Z-99", name="Overflow cage"
    )
    putaway_default = default_template(admin_client, "putaway_label")

    preview = admin_client.get(
        f"/api/v1/documents/templates/{putaway_default['id']}/preview-data",
        params={"record_id": location["id"]},
    )
    assert preview.status_code == 200, preview.text
    resolved = preview.json()
    assert resolved["sample"] is False
    barcodes = find_blocks(resolved, "document_footer", "barcode")
    assert barcodes and barcodes[0]["value"] == "Z-99"
    field_values = {
        b["field"]: b["value"] for b in resolved["sections"]["pre_grid"] if b.get("kind") == "field"
    }
    assert field_values.get("location_name") == "Overflow cage"

    response = admin_client.post(
        f"/api/v1/documents/putaway-labels/{location['id']}/document.pdf", json={}
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")

    attachment_count = doc_session.execute(
        select(func.count()).select_from(Attachment)
    ).scalar_one()
    assert attachment_count == 0


# ---------------------------------------------------------------------------
# DOC-10 sample previews
# ---------------------------------------------------------------------------


def test_DOC_10_so_ack_and_package_sample_previews(admin_client: TestClient) -> None:
    so_default = default_template(admin_client, "sales_order_acknowledgement")
    sample = admin_client.get(f"/api/v1/documents/templates/{so_default['id']}/preview-data")
    assert sample.status_code == 200, sample.text
    assert sample.json()["sample"] is True
    assert find_blocks(sample.json(), "grid", "table")[0]["rows"]

    # The real assemblers are wired, so an unknown record id is a plain 404
    # (sample previews above still work with no record).
    real_so = admin_client.get(
        f"/api/v1/documents/templates/{so_default['id']}/preview-data",
        params={"record_id": str(uuid.uuid4())},
    )
    assert real_so.status_code == 404, real_so.text
    assert "Sales order not found" in real_so.text

    package_default = default_template(admin_client, "package_label")
    package_sample = admin_client.get(
        f"/api/v1/documents/templates/{package_default['id']}/preview-data"
    )
    assert package_sample.status_code == 200, package_sample.text
    assert package_sample.json()["sample"] is True

    real_package = admin_client.get(
        f"/api/v1/documents/templates/{package_default['id']}/preview-data",
        params={"record_id": str(uuid.uuid4())},
    )
    assert real_package.status_code == 404, real_package.text
    assert "Shipment package not found" in real_package.text


# ---------------------------------------------------------------------------
# Draft resolve preview (designer WYSIWYG slice 1)
# ---------------------------------------------------------------------------


def test_resolve_preview_draft_layout_renders_unsaved_changes(
    admin_client: TestClient,
) -> None:
    template = default_template(admin_client, "purchase_order")
    draft = copy.deepcopy(template["layout"])
    draft["sections"]["document_header"][0] = {
        "type": "text",
        "text": "UNSAVED DRAFT HEADING",
        "bold": True,
        "size_pt": 16,
    }
    override = {"width_mm": "200", "height_mm": "280", "margin_mm": "12"}
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": draft, "page": override},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["sample"] is True
    assert resolved["document_type"] == "purchase_order"
    assert resolved["template_id"] == template["id"]
    assert resolved["template_version"] == template["version"]
    assert "UNSAVED DRAFT HEADING" in [
        block.get("text") for block in find_blocks(resolved, "document_header", "text")
    ]
    assert resolved["page"] == override

    # Omitting page keeps the template's saved page setup.
    saved_preview = admin_client.get(f"/api/v1/documents/templates/{template['id']}/preview-data")
    assert saved_preview.status_code == 200, saved_preview.text
    layout_only = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": draft},
    )
    assert layout_only.status_code == 200, layout_only.text
    assert layout_only.json()["page"] == saved_preview.json()["page"]
    assert layout_only.json()["sample"] is True

    # Resolving a draft never mutates the saved template row.
    after = admin_client.get(f"/api/v1/documents/templates/{template['id']}")
    assert after.status_code == 200, after.text
    assert after.json()["layout"] == template["layout"]
    assert after.json()["version"] == template["version"]


def test_resolve_preview_invalid_layout_rejected_422(admin_client: TestClient) -> None:
    template = default_template(admin_client, "purchase_order")
    url = f"/api/v1/documents/templates/{template['id']}/resolve-preview"

    table_in_header = copy.deepcopy(template["layout"])
    table_in_header["sections"]["page_header"].append(
        {
            "type": "table",
            "source": "lines",
            "columns": [{"field": "product_sku", "width_pct": 100}],
        }
    )
    response = admin_client.post(url, json={"layout": table_in_header})
    assert response.status_code == 422, response.text
    errors = response.json()["error"]["details"]["errors"]
    assert any(entry["path"].startswith("sections.page_header") for entry in errors), errors

    unknown_field = copy.deepcopy(template["layout"])
    unknown_field["sections"]["pre_grid"].append({"type": "field", "field": "nope_field"})
    response2 = admin_client.post(url, json={"layout": unknown_field})
    assert response2.status_code == 422, response2.text
    errors2 = response2.json()["error"]["details"]["errors"]
    assert any(
        entry["path"].startswith("sections.pre_grid") and "nope_field" in entry["message"]
        for entry in errors2
    ), errors2


def test_resolve_preview_unknown_template_404(admin_client: TestClient) -> None:
    layout = seeded_layout(admin_client, "purchase_order")
    response = admin_client.post(
        f"/api/v1/documents/templates/{uuid.uuid4()}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 404, response.text
    assert "Document template not found" in response.text


def test_resolve_preview_requires_design_permission(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine
) -> None:
    template = default_template(admin_client, "purchase_order")
    layout = seeded_layout(admin_client, "purchase_order")
    create_user(
        doc_session,
        login="buyer12",
        password=PASSWORD,
        permission_codes=["purchasing:order:view"],
    )
    sign_in(admin_client, platform_engine, "buyer12", PASSWORD)
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 403, response.text


def test_resolve_preview_strict_body_and_page_constraints(admin_client: TestClient) -> None:
    template = default_template(admin_client, "purchase_order")
    layout = copy.deepcopy(template["layout"])
    url = f"/api/v1/documents/templates/{template['id']}/resolve-preview"

    unknown_key = admin_client.post(url, json={"layout": layout, "record_id": str(uuid.uuid4())})
    assert unknown_key.status_code == 422, unknown_key.text
    assert unknown_key.json()["error"]["code"] == "validation_error"

    missing_layout = admin_client.post(url, json={})
    assert missing_layout.status_code == 422, missing_layout.text

    bad_margin = admin_client.post(
        url,
        json={
            "layout": layout,
            "page": {"width_mm": "210", "height_mm": "297", "margin_mm": "201"},
        },
    )
    assert bad_margin.status_code == 422, bad_margin.text

    unknown_page_key = admin_client.post(
        url,
        json={
            "layout": layout,
            "page": {
                "width_mm": "210",
                "height_mm": "297",
                "margin_mm": "10",
                "extra": "1",
            },
        },
    )
    assert unknown_page_key.status_code == 422, unknown_page_key.text

    # Semantic page check mirrors save time: margins must leave room for content.
    bad_page_fit = admin_client.post(
        url,
        json={
            "layout": layout,
            "page": {"width_mm": "20", "height_mm": "20", "margin_mm": "10"},
        },
    )
    assert bad_page_fit.status_code == 422, bad_page_fit.text
    assert bad_page_fit.json()["error"]["code"] == "unprocessable"


# ---------------------------------------------------------------------------
# DOC-11 permissions
# ---------------------------------------------------------------------------


def test_DOC_11_design_permissions(
    admin_client: TestClient, doc_session: Session, platform_engine: Engine
) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    layout = seeded_layout(admin_client, "purchase_order")

    create_user(
        doc_session,
        login="buyer11",
        password=PASSWORD,
        permission_codes=["purchasing:order:view"],
    )
    sign_in(admin_client, platform_engine, "buyer11", PASSWORD)

    data = admin_client.get(f"/api/v1/documents/purchase-orders/{po['id']}/document-data")
    assert data.status_code == 200, data.text

    pdf = admin_client.post(f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf", json={})
    assert pdf.status_code == 200, pdf.text
    assert pdf.content.startswith(b"%PDF")

    active = admin_client.get(
        "/api/v1/documents/templates/active", params={"document_type": "purchase_order"}
    )
    assert active.status_code == 200, active.text

    create = admin_client.post(
        "/api/v1/documents/templates",
        json={
            "document_type": "purchase_order",
            "name": "Buyer PO",
            "page_width_mm": "210",
            "page_height_mm": "297",
            "margin_mm": "10",
            "layout": layout,
        },
        headers=idempotency_headers(),
    )
    assert create.status_code == 403, create.text

    profile_headers = idempotency_headers()
    profile_headers["If-Match"] = '"1"'
    patch = admin_client.patch(
        "/api/v1/documents/company-profile",
        json={"company_name": "Nope"},
        headers=profile_headers,
    )
    assert patch.status_code == 403, patch.text

    management_list = admin_client.get("/api/v1/documents/templates")
    assert management_list.status_code == 403, management_list.text

    create_user(doc_session, login="nobody11", password=PASSWORD, permission_codes=[])
    sign_in(admin_client, platform_engine, "nobody11", PASSWORD)
    denied = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf", json={}
    )
    assert denied.status_code == 403, denied.text


# ---------------------------------------------------------------------------
# DOC-12 no DELETE
# ---------------------------------------------------------------------------


def test_DOC_12_no_delete_endpoint(admin_client: TestClient) -> None:
    default = default_template(admin_client, "purchase_order")
    deleted_template = admin_client.delete(f"/api/v1/documents/templates/{default['id']}")
    assert deleted_template.status_code == 405, deleted_template.text
    deleted_profile = admin_client.delete("/api/v1/documents/company-profile")
    assert deleted_profile.status_code == 405, deleted_profile.text


# ---------------------------------------------------------------------------
# DOC-13..17 party-scoped templates (amendment)
# ---------------------------------------------------------------------------


def _marked_layout(client: TestClient, marker: str) -> dict[str, Any]:
    layout = seeded_layout(client, "purchase_order")
    layout["sections"]["document_header"][0] = {
        "type": "text",
        "text": marker,
        "bold": True,
        "size_pt": 16,
    }
    return layout


def _header_texts(resolved: dict[str, Any]) -> list[str]:
    return [
        b.get("text", "")
        for b in resolved["sections"]["document_header"]
        if b.get("kind") == "text"
    ]


def test_DOC_13_supplier_default_coexists_and_resolves(admin_client: TestClient) -> None:
    w = world(admin_client)
    other_supplier = make_supplier(admin_client, code="SUP-002")
    po_own = standard_po(admin_client, w)
    po_other = standard_po(admin_client, w, supplier_id=other_supplier["id"])

    global_default = default_template(admin_client, "purchase_order")
    party = create_template_ok(
        admin_client,
        "purchase_order",
        "Supplier One PO",
        layout=_marked_layout(admin_client, "SUPPLIER ONE PO"),
        supplier_id=w["supplier"]["id"],
        is_default=True,
    )
    assert party["is_default"] is True
    assert party["supplier_id"] == w["supplier"]["id"]

    rows = templates(admin_client, document_type="purchase_order")
    by_id = {row["id"]: row for row in rows}
    assert by_id[global_default["id"]]["is_default"] is True
    assert by_id[party["id"]]["is_default"] is True

    own = admin_client.get(f"/api/v1/documents/purchase-orders/{po_own['id']}/document-data")
    assert own.status_code == 200, own.text
    assert own.json()["template_id"] == party["id"]
    assert "SUPPLIER ONE PO" in _header_texts(own.json())

    other = admin_client.get(f"/api/v1/documents/purchase-orders/{po_other['id']}/document-data")
    assert other.status_code == 200, other.text
    assert other.json()["template_id"] == global_default["id"]

    picker = admin_client.get(
        "/api/v1/documents/templates/active",
        params={"document_type": "purchase_order", "supplier_id": w["supplier"]["id"]},
    )
    assert picker.status_code == 200, picker.text
    picker_ids = {row["id"] for row in picker.json()}
    assert party["id"] in picker_ids
    assert global_default["id"] in picker_ids

    pdf = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po_own['id']}/document.pdf", json={}
    )
    assert pdf.status_code == 200, pdf.text


def test_DOC_14_explicit_template_party_mismatch_rejected(admin_client: TestClient) -> None:
    w = world(admin_client)
    other_supplier = make_supplier(admin_client, code="SUP-012")
    po_other = standard_po(admin_client, w, supplier_id=other_supplier["id"])
    party = create_template_ok(
        admin_client,
        "purchase_order",
        "Supplier One Only",
        supplier_id=w["supplier"]["id"],
        is_default=True,
    )
    global_default = default_template(admin_client, "purchase_order")

    mismatch = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po_other['id']}/document-data",
        params={"template_id": party["id"]},
    )
    assert mismatch.status_code == 422, mismatch.text
    assert "different supplier" in mismatch.text

    mismatch_pdf = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po_other['id']}/document.pdf",
        json={"template_id": party["id"]},
    )
    assert mismatch_pdf.status_code == 422, mismatch_pdf.text

    explicit_global = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po_other['id']}/document-data",
        params={"template_id": global_default["id"]},
    )
    assert explicit_global.status_code == 200, explicit_global.text
    assert explicit_global.json()["template_id"] == global_default["id"]


def test_DOC_15_party_scope_type_rules(admin_client: TestClient) -> None:
    w = world(admin_client)
    customer = create_customer(admin_client, code="CUS-DOC15")
    supplier_id = w["supplier"]["id"]
    customer_id = customer["id"]

    so_with_supplier = create_template(
        admin_client,
        "sales_order_acknowledgement",
        "Bad SO Scope",
        supplier_id=supplier_id,
    )
    assert so_with_supplier.status_code == 422, so_with_supplier.text

    po_with_customer = create_template(
        admin_client, "purchase_order", "Bad PO Scope", customer_id=customer_id
    )
    assert po_with_customer.status_code == 422, po_with_customer.text

    label_with_supplier = create_template(
        admin_client, "putaway_label", "Bad Label Scope", supplier_id=supplier_id
    )
    assert label_with_supplier.status_code == 422, label_with_supplier.text

    package_with_customer = create_template(
        admin_client, "package_label", "Bad Package Scope", customer_id=customer_id
    )
    assert package_with_customer.status_code == 422, package_with_customer.text

    both_parties = create_template(
        admin_client,
        "purchase_order",
        "Both Parties PO",
        supplier_id=supplier_id,
        customer_id=customer_id,
    )
    assert both_parties.status_code == 422, both_parties.text


def test_DOC_16_set_default_scoped_swap_and_fallback(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    global_default = default_template(admin_client, "purchase_order")

    first_party = create_template_ok(
        admin_client,
        "purchase_order",
        "Party PO A",
        supplier_id=w["supplier"]["id"],
        is_default=True,
    )
    second_party = create_template_ok(
        admin_client,
        "purchase_order",
        "Party PO B",
        supplier_id=w["supplier"]["id"],
        is_default=True,
    )
    rows = templates(admin_client, document_type="purchase_order")
    by_id = {row["id"]: row for row in rows}
    assert by_id[first_party["id"]]["is_default"] is False
    assert by_id[second_party["id"]]["is_default"] is True
    assert by_id[global_default["id"]]["is_default"] is True
    assert by_id[global_default["id"]]["is_active"] is True

    command_ok(admin_client, second_party["id"], "deactivate")
    fallback = admin_client.get(f"/api/v1/documents/purchase-orders/{po['id']}/document-data")
    assert fallback.status_code == 200, fallback.text
    assert fallback.json()["template_id"] == global_default["id"]


def test_DOC_17_template_party_scope_immutable_on_patch(admin_client: TestClient) -> None:
    w = world(admin_client)
    other_supplier = make_supplier(admin_client, code="SUP-017")
    party = create_template_ok(
        admin_client,
        "purchase_order",
        "Immutable Scope PO",
        supplier_id=w["supplier"]["id"],
        is_default=True,
    )

    current = admin_client.get(f"/api/v1/documents/templates/{party['id']}")
    assert current.status_code == 200, current.text
    headers = idempotency_headers()
    headers["If-Match"] = f'"{current.json()["version"]}"'
    changed = admin_client.patch(
        f"/api/v1/documents/templates/{party['id']}",
        json={"supplier_id": other_supplier["id"]},
        headers=headers,
    )
    assert changed.status_code == 422, changed.text
    assert "immutable" in changed.text

    renamed = patch_template_ok(
        admin_client,
        party["id"],
        {"name": "Immutable Scope PO Renamed", "supplier_id": w["supplier"]["id"]},
    )
    assert renamed["name"] == "Immutable Scope PO Renamed"
    assert renamed["supplier_id"] == w["supplier"]["id"]


# ---------------------------------------------------------------------------
# DOC-18..21 block position (row placement, distinct from align)
# ---------------------------------------------------------------------------


def _totals_block(layout: dict[str, Any]) -> dict[str, Any]:
    for block in layout["sections"]["post_grid"]:
        if block.get("type") == "totals":
            totals: dict[str, Any] = block
            return totals
    raise AssertionError("no totals block in layout")


def test_DOC_18_block_position_schema_accepts_applicable_and_rejects_spacer(
    admin_client: TestClient,
) -> None:
    layout = seeded_layout(admin_client, "purchase_order")
    # Applicable blocks accept each value; omitted position defaults to left.
    text_block = layout["sections"]["document_header"][0]
    text_block["position"] = "center"
    _totals_block(layout)["position"] = "right"
    created = create_template_ok(admin_client, "purchase_order", "Positioned PO", layout=layout)
    created_text = created["layout"]["sections"]["document_header"][0]
    assert created_text["position"] == "center"
    assert _totals_block(created["layout"])["position"] == "right"
    # Seeded logo stays left (explicit/default) and a field without the key
    # comes back as the left default after validation.
    assert created["layout"]["sections"]["page_header"][0]["position"] == "left"
    assert created["layout"]["sections"]["pre_grid"][0]["position"] == "left"

    # spacer and page_break have no position key (strict extra=forbid).
    spacer_layout = seeded_layout(admin_client, "purchase_order")
    spacer = next(b for b in spacer_layout["sections"]["post_grid"] if b["type"] == "spacer")
    spacer["position"] = "right"
    spacer_response = create_template(
        admin_client, "purchase_order", "Spacer Position PO", layout=spacer_layout
    )
    assert spacer_response.status_code == 422, spacer_response.text

    break_layout = seeded_layout(admin_client, "purchase_order")
    break_layout["sections"]["document_footer"].append({"type": "page_break", "position": "left"})
    break_response = create_template(
        admin_client, "purchase_order", "Break Position PO", layout=break_layout
    )
    assert break_response.status_code == 422, break_response.text

    # Invalid position values are rejected.
    invalid_layout = seeded_layout(admin_client, "purchase_order")
    invalid_layout["sections"]["pre_grid"][0]["position"] = "middle"
    invalid_response = create_template(
        admin_client, "purchase_order", "Invalid Position PO", layout=invalid_layout
    )
    assert invalid_response.status_code == 422, invalid_response.text


def test_DOC_19_block_position_resolved_po_data_carries_position(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    layout = seeded_layout(admin_client, "purchase_order")
    layout["sections"]["page_header"][0]["position"] = "center"  # logo
    _totals_block(layout)["position"] = "right"
    custom = create_template_ok(
        admin_client, "purchase_order", "Resolved Position PO", layout=layout
    )

    response = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po['id']}/document-data",
        params={"template_id": custom["id"]},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()

    logo = find_blocks(resolved, "page_header", "logo")[0]
    assert logo["position"] == "center"
    assert logo["align"] == "left"  # align is content alignment, unchanged
    totals = find_blocks(resolved, "post_grid", "totals")[0]
    assert totals["position"] == "right"
    assert totals["align"] == "right"
    field_blocks = find_blocks(resolved, "pre_grid", "field") + [
        inner
        for column in find_blocks(resolved, "pre_grid", "column")
        for inner in column["blocks"]
        if inner.get("kind") == "field"
    ]
    assert field_blocks and all(b["position"] == "left" for b in field_blocks)
    table = find_blocks(resolved, "grid", "table")[0]
    assert table["position"] == "left"
    text_block = find_blocks(resolved, "document_header", "text")[0]
    assert text_block["position"] == "left"
    spacer = find_blocks(resolved, "post_grid", "spacer")[0]
    assert "position" not in spacer


def test_DOC_20_block_position_grouping_helper_isolates_non_left_and_offsets() -> None:
    from app.domains.documents.render_pdf import _group_rows, _solo_offset_pct

    def blk(kind: str, width: int, position: str | None = None) -> dict[str, Any]:
        block: dict[str, Any] = {"kind": kind, "width_pct": width}
        if position is not None:
            block["position"] = position
        return block

    rows = _group_rows(
        [
            blk("field", 50),
            blk("field", 50),
            blk("totals", 50, "right"),
            blk("field", 50),
            blk("text", 40, "center"),
            blk("text", 60),
        ]
    )
    assert [[b["kind"] for b in row] for row in rows] == [
        ["field", "field"],
        ["totals"],
        ["field"],
        ["text"],
        ["text"],
    ]

    # Legacy blocks without a position key group as left and offset by zero.
    legacy_rows = _group_rows([blk("field", 50), blk("field", 50)])
    assert len(legacy_rows) == 1
    assert _solo_offset_pct(blk("field", 50)) == 0.0
    assert _solo_offset_pct(blk("field", 50, "left")) == 0.0
    assert _solo_offset_pct(blk("totals", 50, "right")) == 50.0
    assert _solo_offset_pct(blk("text", 40, "center")) == 30.0
    assert _solo_offset_pct(blk("text", 100, "right")) == 0.0


def test_DOC_21_block_position_pdf_with_right_totals_renders(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    layout = seeded_layout(admin_client, "purchase_order")
    totals = _totals_block(layout)
    totals["position"] = "right"
    totals["width_pct"] = 50
    custom = create_template_ok(
        admin_client, "purchase_order", "Right Totals PDF PO", layout=layout
    )

    response = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": custom["id"]},
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")


# ---------------------------------------------------------------------------
# DOC-22..24 column groups (stacked blocks inside a width_pct column)
# ---------------------------------------------------------------------------


def _column_pre_grid_layout(client: TestClient) -> dict[str, Any]:
    layout = seeded_layout(client, "purchase_order")
    layout["sections"]["pre_grid"] = [
        {
            "type": "column",
            "width_pct": 50,
            "blocks": [
                {"type": "field", "field": "supplier_name", "width_pct": 100},
                {"type": "field", "field": "order_date", "width_pct": 100, "format": "uk_long"},
            ],
        },
        {
            "type": "column",
            "width_pct": 50,
            "blocks": [{"type": "field", "field": "warehouse_name", "width_pct": 100}],
        },
    ]
    return layout


def test_DOC_22_column_block_validates_resolves_and_seeded_po_has_column(
    admin_client: TestClient,
) -> None:
    seeded = seeded_layout(admin_client, "purchase_order")
    assert any(b.get("type") == "column" for b in seeded["sections"]["pre_grid"])
    seeded_so = seeded_layout(admin_client, "sales_order_acknowledgement")
    assert any(b.get("type") == "column" for b in seeded_so["sections"]["pre_grid"])

    w = world(admin_client)
    po = standard_po(admin_client, w)
    detail = get_po(admin_client, po["id"])
    custom = create_template_ok(
        admin_client,
        "purchase_order",
        "Column PO",
        layout=_column_pre_grid_layout(admin_client),
    )
    created_column = custom["layout"]["sections"]["pre_grid"][0]
    assert created_column["type"] == "column"
    assert created_column["width_pct"] == 50
    assert created_column["blocks"][0]["field"] == "supplier_name"

    response = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po['id']}/document-data",
        params={"template_id": custom["id"]},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    columns = find_blocks(resolved, "pre_grid", "column")
    assert len(columns) == 2
    assert columns[0]["width_pct"] == 50
    assert columns[0]["position"] == "left"
    inner_fields = {b["field"]: b for b in columns[0]["blocks"] if b.get("kind") == "field"}
    assert inner_fields["supplier_name"]["value"]
    year, month, day = detail["order_date"].split("-")
    month_names = [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
    ]
    assert inner_fields["order_date"]["value"] == f"{int(day)} {month_names[int(month) - 1]} {year}"
    assert columns[1]["blocks"][0]["field"] == "warehouse_name"


def test_DOC_23_column_rejections(admin_client: TestClient) -> None:
    # Column inside column is rejected by the strict inner-block union.
    layout = seeded_layout(admin_client, "purchase_order")
    layout["sections"]["pre_grid"] = [
        {
            "type": "column",
            "width_pct": 50,
            "blocks": [{"type": "column", "width_pct": 50, "blocks": []}],
        }
    ]
    response = create_template(admin_client, "purchase_order", "Nested Column PO", layout=layout)
    assert response.status_code == 422, response.text

    # A table inside a column in page_header is still banned (recursion).
    layout2 = seeded_layout(admin_client, "purchase_order")
    layout2["sections"]["page_header"] = [
        {
            "type": "column",
            "width_pct": 50,
            "blocks": [
                {
                    "type": "table",
                    "source": "lines",
                    "width_pct": 100,
                    "columns": [{"field": "product_sku", "width_pct": 100}],
                }
            ],
        }
    ]
    response2 = create_template(
        admin_client, "purchase_order", "Header Column Table PO", layout=layout2
    )
    assert response2.status_code == 422, response2.text
    assert "sections.page_header" in response2.text

    # A lines table only inside a grid column does not satisfy the
    # required top-level grid table rule.
    layout3 = seeded_layout(admin_client, "purchase_order")
    layout3["sections"]["grid"] = [
        {
            "type": "column",
            "width_pct": 100,
            "blocks": [
                {
                    "type": "table",
                    "source": "lines",
                    "width_pct": 100,
                    "columns": [{"field": "product_sku", "width_pct": 100}],
                }
            ],
        }
    ]
    response3 = create_template(admin_client, "purchase_order", "Grid Column PO", layout=layout3)
    assert response3.status_code == 422, response3.text
    assert "sections.grid" in response3.text


def test_DOC_24_column_layout_pdf_renders(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    custom = create_template_ok(
        admin_client,
        "purchase_order",
        "Column PDF PO",
        layout=_column_pre_grid_layout(admin_client),
    )
    response = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": custom["id"]},
    )
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"%PDF")


# ---------------------------------------------------------------------------
# DOC-25 conditional visibility (slice 4 pick-list rules)
# ---------------------------------------------------------------------------


def _text_with_rule(text: str, rule: dict[str, Any]) -> dict[str, Any]:
    return {"type": "text", "text": text, "width_pct": 100, "visible_when": rule}


def _resolved_texts(resolved: dict[str, Any], section: str) -> dict[str, dict[str, Any]]:
    return {
        block["text"]: block
        for block in resolved["sections"][section]
        if block.get("kind") == "text"
    }


def test_DOC_25_visible_when_ops_evaluate_against_sample_data(
    admin_client: TestClient,
) -> None:
    template = default_template(admin_client, "purchase_order")
    layout = copy.deepcopy(template["layout"])
    layout["sections"]["document_header"].extend(
        [
            _text_with_rule("A-is-set", {"field": "supplier_name", "op": "is_set"}),
            _text_with_rule("B-is-set-empty", {"field": "company_name", "op": "is_set"}),
            _text_with_rule("C-not-set-empty", {"field": "company_name", "op": "is_not_set"}),
            _text_with_rule(
                "D-equals-ok",
                {"field": "document_number", "op": "equals", "value": "PO-20261211-042"},
            ),
            _text_with_rule(
                "E-equals-bad",
                {"field": "document_number", "op": "equals", "value": "PO-WRONG"},
            ),
            _text_with_rule(
                "F-not-equals", {"field": "reference", "op": "not_equals", "value": "NOPE"}
            ),
        ]
    )
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 200, response.text
    texts = _resolved_texts(response.json(), "document_header")

    # Visible blocks carry no key at all (wire stays byte-identical by default).
    assert "visible" not in texts["A-is-set"]
    assert texts["B-is-set-empty"].get("visible") is False
    assert "visible" not in texts["C-not-set-empty"]
    assert "visible" not in texts["D-equals-ok"]
    assert texts["E-equals-bad"].get("visible") is False
    assert "visible" not in texts["F-not-equals"]


def test_DOC_25_visible_when_validation_rejects_field_scope_and_missing_value(
    admin_client: TestClient,
) -> None:
    template = default_template(admin_client, "purchase_order")
    url = f"/api/v1/documents/templates/{template['id']}/resolve-preview"

    unknown = copy.deepcopy(template["layout"])
    unknown["sections"]["document_header"].append(
        _text_with_rule("x", {"field": "nope_field", "op": "is_set"})
    )
    response = admin_client.post(url, json={"layout": unknown})
    assert response.status_code == 422, response.text
    errors = response.json()["error"]["details"]["errors"]
    assert any(
        "visible_when.field" in entry["path"] and "nope_field" in entry["message"]
        for entry in errors
    ), errors

    # field_map holds header/page/totals scopes: a totals key is known but
    # out of scope for a visibility rule (lines/charges keys report unknown,
    # same as field blocks do today).
    wrong_scope = copy.deepcopy(template["layout"])
    wrong_scope["sections"]["document_header"].append(
        _text_with_rule("y", {"field": "grand_total", "op": "is_set"})
    )
    response2 = admin_client.post(url, json={"layout": wrong_scope})
    assert response2.status_code == 422, response2.text
    errors2 = response2.json()["error"]["details"]["errors"]
    assert any(
        "visible_when.field" in entry["path"] and "cannot drive visibility" in entry["message"]
        for entry in errors2
    ), errors2

    missing_value = copy.deepcopy(template["layout"])
    missing_value["sections"]["document_header"].append(
        _text_with_rule("z", {"field": "supplier_name", "op": "equals", "value": ""})
    )
    response3 = admin_client.post(url, json={"layout": missing_value})
    assert response3.status_code == 422, response3.text
    errors3 = response3.json()["error"]["details"]["errors"]
    assert any(
        "visible_when.value" in entry["path"] and "value is required" in entry["message"]
        for entry in errors3
    ), errors3


def test_DOC_25_visible_when_hidden_block_omitted_from_resolved_and_pdf(
    admin_client: TestClient,
) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    layout = seeded_layout(admin_client, "purchase_order")
    layout["sections"]["document_header"].extend(
        [
            _text_with_rule(
                "HIDDEN MARKER",
                {"field": "document_number", "op": "equals", "value": "PO-WRONG"},
            ),
            {"type": "text", "text": "VISIBLE MARKER", "width_pct": 100},
        ]
    )
    custom = create_template_ok(admin_client, "purchase_order", "Visibility PO", layout=layout)

    data_response = admin_client.get(
        f"/api/v1/documents/purchase-orders/{po['id']}/document-data",
        params={"template_id": custom["id"]},
    )
    assert data_response.status_code == 200, data_response.text
    resolved = data_response.json()
    texts = _resolved_texts(resolved, "document_header")
    assert texts["HIDDEN MARKER"].get("visible") is False
    assert "visible" not in texts["VISIBLE MARKER"]

    pdf_response = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": custom["id"]},
    )
    assert pdf_response.status_code == 200, pdf_response.text
    content = _pdf_content_stream(pdf_response.content)
    assert b"HIDDEN MARKER" not in content
    assert b"VISIBLE MARKER" in content


def test_DOC_25_visible_when_column_hides_subtree(admin_client: TestClient) -> None:
    template = default_template(admin_client, "purchase_order")
    layout = copy.deepcopy(template["layout"])
    layout["sections"]["pre_grid"] = [
        {
            "type": "column",
            "width_pct": 50,
            "visible_when": {"field": "company_name", "op": "is_set"},
            "blocks": [
                {"type": "text", "text": "COLUMN CHILD", "width_pct": 100},
            ],
        },
        {"type": "text", "text": "STANDALONE", "width_pct": 50},
    ]
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    column = next(b for b in resolved["sections"]["pre_grid"] if b.get("kind") == "column")
    assert column.get("visible") is False
    # The child resolves normally; the whole subtree is dropped by the renderers.
    assert column["blocks"][0]["text"] == "COLUMN CHILD"
    assert "visible" not in column["blocks"][0]
    standalone = next(b for b in resolved["sections"]["pre_grid"] if b.get("kind") == "text")
    assert standalone["text"] == "STANDALONE"


# ---------------------------------------------------------------------------
# Colour (Matt's 2026-12-26 amendment) + slice 4 block types (QR, rule)
# ---------------------------------------------------------------------------


def _pdf_content_stream(pdf: bytes) -> bytes:
    """Decode every PDF content stream (ASCII85+Flate) to raw operators."""
    import base64
    import re
    import zlib

    blob = b""
    for match in re.findall(rb"stream\r?\n(.*?)endstream", pdf, re.S):
        payload = match.strip(b"\r\n")
        try:
            blob += zlib.decompress(base64.a85decode(payload, adobe=True))
        except Exception:
            try:
                blob += zlib.decompress(payload)
            except Exception:
                blob += payload
    return blob


def test_colour_schema_pattern_default_and_legacy_layouts(admin_client: TestClient) -> None:
    layout = seeded_layout(admin_client, "purchase_order")
    coloured = layout["sections"]["document_header"][0]
    coloured["colour"] = "#FF0000"
    ok = create_template(admin_client, "purchase_order", "Colour OK", layout=layout)
    assert ok.status_code == 201, ok.text

    bad = seeded_layout(admin_client, "purchase_order")
    bad["sections"]["document_header"][0]["colour"] = "red"
    rejected = create_template(admin_client, "purchase_order", "Colour Bad", layout=bad)
    assert rejected.status_code == 422, rejected.text
    assert "colour" in rejected.text

    # Legacy layouts (no colour / visible_when keys anywhere) still validate.
    legacy = create_template(
        admin_client,
        "purchase_order",
        "Legacy No Colour",
        layout=seeded_layout(admin_client, "purchase_order"),
    )
    assert legacy.status_code == 201, legacy.text


def test_colour_emitted_only_when_non_default(admin_client: TestClient) -> None:
    template = default_template(admin_client, "purchase_order")
    layout = copy.deepcopy(template["layout"])
    layout["sections"]["document_header"].extend(
        [
            {"type": "text", "text": "RED", "width_pct": 50, "colour": "#ff0000"},
            {"type": "text", "text": "BLACK", "width_pct": 50, "colour": "#000000"},
            {"type": "text", "text": "LEGACY", "width_pct": 100},
        ]
    )
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 200, response.text
    texts = _resolved_texts(response.json(), "document_header")
    assert texts["RED"]["colour"] == "#ff0000"
    assert "colour" not in texts["BLACK"]
    assert "colour" not in texts["LEGACY"]

    # Unmodified seeded templates resolve with no slice-4 keys at all, once the
    # profile holds the details a purchase order hides while they are empty.
    url = "/api/v1/documents/company-profile"
    profile = admin_client.patch(
        url,
        json={
            "accounts_payable_email": "invoices@example.com",
            "purchase_terms_location": "www.example.com/purchase-terms",
        },
        headers=idempotency_headers() | {"If-Match": admin_client.get(url).headers["etag"]},
    )
    assert profile.status_code == 200, profile.text
    for document_type in DOC_TYPES:
        seeded = seeded_layout(admin_client, document_type)
        plain = admin_client.post(
            f"/api/v1/documents/templates/{default_template(admin_client, document_type)['id']}"
            "/resolve-preview",
            json={"layout": seeded},
        )
        assert plain.status_code == 200, plain.text
        dump = plain.text
        assert '"colour"' not in dump, document_type
        # An invoice always hides what only a credit note prints.
        if document_type != "sales_invoice":
            assert '"visible"' not in dump, document_type


def test_colour_pdf_content_stream_golden(admin_client: TestClient) -> None:
    w = world(admin_client)
    po = standard_po(admin_client, w)
    layout = seeded_layout(admin_client, "purchase_order")
    layout["sections"]["document_header"].append(
        {"type": "text", "text": "GOLDEN RED", "width_pct": 100, "colour": "#ff0000"}
    )
    red_template = create_template_ok(
        admin_client, "purchase_order", "Golden Red PO", layout=layout
    )
    red_pdf = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": red_template["id"]},
    )
    assert red_pdf.status_code == 200, red_pdf.text
    red_content = _pdf_content_stream(red_pdf.content)
    assert b"GOLDEN RED" in red_content
    # #ff0000 -> 1 0 0 rg fill operator, the exact cross-renderer contract.
    assert b"1 0 0 rg" in red_content

    black_template = create_template_ok(
        admin_client,
        "purchase_order",
        "Golden Black PO",
        layout=seeded_layout(admin_client, "purchase_order"),
    )
    black_pdf = admin_client.post(
        f"/api/v1/documents/purchase-orders/{po['id']}/document.pdf",
        json={"template_id": black_template["id"]},
    )
    assert black_pdf.status_code == 200, black_pdf.text
    black_content = _pdf_content_stream(black_pdf.content)
    assert b"1 0 0 rg" not in black_content


def test_qr_and_rule_blocks_validate_resolve_and_render(admin_client: TestClient) -> None:
    from app.domains.documents.render_pdf import render_pdf
    from app.domains.documents.services import _qr_matrix

    # QR needs a barcode-capable text field; location_code exists on labels.
    layout = seeded_layout(admin_client, "putaway_label")
    layout["sections"]["document_header"] = [
        {"type": "qr", "field": "location_code", "width_pct": 40},
        {"type": "rule", "width_pct": 100, "colour": "#0000ff"},
    ]
    created = create_template(admin_client, "putaway_label", "QR Rule Label", layout=layout)
    assert created.status_code == 201, created.text

    template = default_template(admin_client, "putaway_label")
    response = admin_client.post(
        f"/api/v1/documents/templates/{template['id']}/resolve-preview",
        json={"layout": layout},
    )
    assert response.status_code == 200, response.text
    resolved = response.json()
    qr_block = next(b for b in resolved["sections"]["document_header"] if b.get("kind") == "qr")
    assert qr_block["value"]
    assert qr_block["matrix"] and all(
        set(row) <= {"0", "1"} and len(row) == len(qr_block["matrix"][0])
        for row in qr_block["matrix"]
    )
    rule_block = next(b for b in resolved["sections"]["document_header"] if b.get("kind") == "rule")
    assert rule_block["colour"] == "#0000ff"
    assert rule_block["width_pct"] == 100

    # Both renderers draw from the same matrix: PDF emits QR module rects and
    # the blue rule stroke.
    content = _pdf_content_stream(render_pdf(resolved, None))
    assert b" re" in content  # QR modules are filled rectangles
    assert b"0 0 1 RG" in content  # rule stroke colour

    # Empty payloads encode to an empty matrix (renderers draw nothing).
    assert _qr_matrix("") == []
    assert len(_qr_matrix("LOC-001")) == len(_qr_matrix("LOC-001")[0])

    # A QR on a non-barcode-capable field (a date) is rejected at save time.
    bad = seeded_layout(admin_client, "purchase_order")
    bad["sections"]["document_header"] = [{"type": "qr", "field": "order_date", "width_pct": 40}]
    rejected = create_template(admin_client, "purchase_order", "QR Bad Field", layout=bad)
    assert rejected.status_code == 422, rejected.text
    assert "cannot be used as a QR code" in rejected.text
