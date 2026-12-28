"""Company registration details and default document layouts (feature 28).

Revision ID: 20261228_0063
Revises: 20261227_0062
Create Date: 2026-12-28

Adds the company registration number, place of registration and registered
office to the company document profile. The default sales order acknowledgement
gets the shared document layout only where nobody has edited it: the stored
layout must still be the one revision 20261209_0030 wrote. Under the same rule
the default package label prints the delivery address as one block. The
downgrade puts the old layouts back.

The layout is frozen here, so later changes to the application's default do not
change what this revision writes. Blocks list only what differs from
``_DEFAULTS``.
"""

from __future__ import annotations

import copy
import uuid
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261228_0063"
down_revision: str | None = "20261227_0062"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACKNOWLEDGEMENT_ID = "fae879bc-5fc7-5f2a-b81c-5f1d034ef4dd"
_PACKAGE_LABEL_ID = "0be0e250-d51a-5181-b5f5-7555de2c70aa"
_PROFILE_COLUMNS = (
    ("company_registration_number", 20),
    ("registered_in", 50),
    ("registered_office", 300),
)

_FONT = {
    "font_family": "sans",
    "size_pt": 10,
    "bold": False,
    "italic": False,
    "align": "left",
    "colour": "#000000",
}
_PLACE = {"width_pct": 100, "position": "left", "visible_when": None}
_DEFAULTS: dict[str, dict[str, Any]] = {
    "logo": {**_PLACE, "align": "left"},
    "text": {**_PLACE, **_FONT},
    "field": {**_PLACE, **_FONT, "label": None, "show_label": True, "format": None},
    "table": _PLACE,
    "table_column": {"width_pct": 100, **_FONT, "label": None, "format": None},
    "totals": {**_PLACE, **_FONT, "align": "right"},
    "spacer": {"width_pct": 100, "visible_when": None},
    "column": _PLACE,
}
_SECTIONS: dict[str, list[dict[str, Any]]] = {
    "page_header": [
        {"type": "logo", "width_pct": 25},
        {
            "type": "field",
            "field": "company_name",
            "size_pt": 14,
            "bold": True,
            "width_pct": 75,
            "show_label": False,
        },
        {"type": "spacer", "height_mm": "6"},
    ],
    "document_header": [
        {"type": "text", "size_pt": 16, "bold": True, "text": "Sales Order Acknowledgement"},
        {"type": "spacer", "height_mm": "2"},
        {
            "type": "field",
            "field": "document_number",
            "size_pt": 12,
            "bold": True,
            "width_pct": 50,
            "show_label": False,
        },
        {"type": "field", "field": "order_date", "width_pct": 50, "format": "uk_long"},
        {"type": "spacer", "height_mm": "5"},
    ],
    "pre_grid": [
        {
            "type": "column",
            "width_pct": 32,
            "blocks": [
                {"type": "text", "bold": True, "text": "Bill to"},
                {"type": "field", "field": "customer_name", "show_label": False},
                {"type": "field", "field": "customer_address", "show_label": False},
            ],
        },
        {
            "type": "column",
            "width_pct": 32,
            "blocks": [
                {"type": "text", "bold": True, "text": "Deliver to"},
                {"type": "field", "field": "customer_name", "show_label": False},
                {"type": "field", "field": "delivery_address", "show_label": False},
            ],
        },
        {
            "type": "column",
            "width_pct": 36,
            "blocks": [
                {"type": "field", "field": "reference", "label": "Your reference"},
                {"type": "field", "field": "required_date", "format": "uk_long"},
                {"type": "field", "field": "payment_term_code"},
                {"type": "field", "field": "currency_code"},
                {"type": "field", "field": "status_label"},
                {"type": "field", "field": "warehouse_name", "label": "Warehouse"},
            ],
        },
        {"type": "spacer", "height_mm": "6"},
    ],
    "grid": [
        {
            "type": "table",
            "source": "lines",
            "columns": [
                {"field": "product_sku", "size_pt": 9, "width_pct": 12},
                {"field": "product_description", "size_pt": 9, "width_pct": 24},
                {"field": "quantity", "size_pt": 9, "align": "right", "width_pct": 7},
                {"field": "uom_code", "size_pt": 9, "width_pct": 7},
                {"field": "unit_price", "size_pt": 9, "align": "right", "width_pct": 11},
                {
                    "field": "discount_percent",
                    "size_pt": 9,
                    "align": "right",
                    "width_pct": 9,
                    "label": "Disc %",
                    "format": "pct_trimmed",
                },
                {"field": "net_amount", "size_pt": 9, "align": "right", "width_pct": 11},
                {
                    "field": "vat_rate_pct",
                    "size_pt": 9,
                    "align": "right",
                    "width_pct": 8,
                    "format": "pct_trimmed",
                },
                {"field": "vat_amount", "size_pt": 9, "align": "right", "width_pct": 10},
                {"field": "gross_amount", "size_pt": 9, "align": "right", "width_pct": 12},
            ],
        }
    ],
    "post_grid": [
        {"type": "spacer", "height_mm": "5"},
        {
            "type": "table",
            "source": "charges",
            "columns": [
                {
                    "field": "definition_name",
                    "size_pt": 9,
                    "width_pct": 38,
                    "label": "Carriage and charges",
                },
                {
                    "field": "basis_quantity",
                    "size_pt": 9,
                    "align": "right",
                    "width_pct": 9,
                    "label": "Qty",
                },
                {"field": "rate", "size_pt": 9, "align": "right", "width_pct": 11},
                {
                    "field": "effective_amount",
                    "size_pt": 9,
                    "align": "right",
                    "width_pct": 12,
                    "label": "Net",
                },
                {
                    "field": "vat_rate_pct",
                    "size_pt": 9,
                    "align": "right",
                    "width_pct": 8,
                    "format": "pct_trimmed",
                },
                {"field": "vat_amount", "size_pt": 9, "align": "right", "width_pct": 10},
                {"field": "gross_amount", "size_pt": 9, "align": "right", "width_pct": 12},
            ],
        },
        {"type": "spacer", "height_mm": "4"},
        {
            "type": "totals",
            "width_pct": 50,
            "position": "right",
            "rows": ["net_total", "charge_net_total", "total_net", "total_vat", "grand_total"],
        },
        {"type": "spacer", "height_mm": "4"},
        {
            "type": "table",
            "width_pct": 50,
            "position": "right",
            "source": "vat_summary",
            "columns": [
                {"field": "vat_rate_label", "size_pt": 9, "width_pct": 30},
                {"field": "net_amount", "size_pt": 9, "align": "right", "width_pct": 35},
                {"field": "vat_amount", "size_pt": 9, "align": "right", "width_pct": 35},
            ],
        },
    ],
    "document_footer": [
        {"type": "spacer", "height_mm": "8"},
        {"type": "field", "field": "next_steps_heading", "bold": True, "show_label": False},
        {"type": "field", "field": "next_steps", "show_label": False},
        {"type": "spacer", "height_mm": "2"},
        {"type": "field", "field": "contact_line", "show_label": False},
    ],
    "page_footer": [
        {
            "type": "field",
            "field": "company_registration_line",
            "size_pt": 7,
            "align": "center",
            "show_label": False,
        },
        {
            "type": "field",
            "field": "company_office_line",
            "size_pt": 7,
            "align": "center",
            "show_label": False,
        },
        {
            "type": "field",
            "field": "document_number",
            "size_pt": 8,
            "width_pct": 50,
            "show_label": False,
        },
        {
            "type": "field",
            "field": "page_number",
            "size_pt": 8,
            "align": "right",
            "width_pct": 50,
            "show_label": False,
        },
    ],
}

_document_template = sa.table(
    "document_template",
    sa.column("id", postgresql.UUID(as_uuid=True)),
    sa.column("layout", postgresql.JSONB),
    sa.column("version", sa.Integer),
)


def _full(block: dict[str, Any]) -> dict[str, Any]:
    full = {**_DEFAULTS[block.get("type", "table_column")], **block}
    for key in ("blocks", "columns"):
        if key in block:
            full[key] = [_full(inner) for inner in block[key]]
    return full


def _old_layouts() -> dict[str, dict[str, Any]]:
    script = context.script.get_revision("20261209_0030")
    layouts = script.module._NEW_LAYOUTS
    return {key: layouts[key] for key in (_ACKNOWLEDGEMENT_ID, _PACKAGE_LABEL_ID)}


def _new_layouts() -> dict[str, dict[str, Any]]:
    label = copy.deepcopy(_old_layouts()[_PACKAGE_LABEL_ID])
    blocks = label["sections"]["post_grid"]
    address = _full({"type": "field", "field": "delivery_address", "show_label": False})
    name, _line1, _line2, _city, _postcode, *rest = blocks
    label["sections"]["post_grid"] = [name, address, *rest]
    order = {name: [_full(b) for b in blocks] for name, blocks in _SECTIONS.items()}
    return {_ACKNOWLEDGEMENT_ID: {"sections": order}, _PACKAGE_LABEL_ID: label}


def _replace_unedited(old: dict[str, dict[str, Any]], new: dict[str, dict[str, Any]]) -> None:
    table = _document_template
    for key, layout in new.items():
        op.get_bind().execute(
            sa.update(table)
            .where(table.c.id == uuid.UUID(key), table.c.layout == old[key])
            .values(layout=layout, version=table.c.version + 1)
        )


def upgrade() -> None:
    for name, length in _PROFILE_COLUMNS:
        op.add_column(
            "company_document_profile",
            sa.Column(name, sa.String(length), nullable=False, server_default=sa.text("''")),
        )
    _replace_unedited(_old_layouts(), _new_layouts())


def downgrade() -> None:
    _replace_unedited(_new_layouts(), _old_layouts())
    for name, _length in reversed(_PROFILE_COLUMNS):
        op.drop_column("company_document_profile", name)
