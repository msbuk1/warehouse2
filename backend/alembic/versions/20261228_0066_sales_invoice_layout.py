"""Invoice terms, other ways to pay and default invoice layout (feature 28).

Revision ID: 20261228_0066
Revises: 20261228_0065
Create Date: 2026-12-28

Adds the terms and the other ways to pay that print on invoices to the company
document profile. The default sales invoice, which credit notes use too, gets the
shared document layout only where nobody has edited it: the stored layout must
still be the one revision 20261226_0054 first wrote. The downgrade puts it back.

Revision 20261226_0054 reads the application's current default, so on an empty
database it already writes the new layout. The first layout is therefore kept
here. The shared parts come from revisions 20261228_0063 and 20261228_0065.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op

# revision identifiers, used by Alembic.
revision: str = "20261228_0066"
down_revision: str | None = "20261228_0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SALES_INVOICE_ID = "6f7dbc29-1de4-544e-b163-a2dc60ca6be2"
_PROFILE_COLUMNS = (("invoice_terms", 500), ("payment_note", 300))


def _field(name: str, **extra: Any) -> dict[str, Any]:
    return {"type": "field", "field": name, **extra}


def _column(width_pct: int, *blocks: dict[str, Any]) -> dict[str, Any]:
    return {"type": "column", "width_pct": width_pct, "blocks": list(blocks)}


def _amount(name: str, width_pct: int) -> dict[str, Any]:
    return {"field": name, "width_pct": width_pct, "align": "right"}


def _text(name: str, width_pct: int) -> dict[str, Any]:
    return {"field": name, "width_pct": width_pct}


_FIRST_SECTIONS: dict[str, list[dict[str, Any]]] = {
    "page_header": [
        {"type": "logo", "width_pct": 25},
        _field("company_name", width_pct=75, show_label=False, bold=True, size_pt=14),
    ],
    "document_header": [
        _field("invoice_type_label", show_label=False, bold=True, size_pt=16, font_family="serif"),
        _field("document_number", width_pct=50, show_label=False, bold=True, size_pt=12),
        _field("document_date", width_pct=50, format="uk_long"),
        _field("due_date", width_pct=50, format="uk_long"),
        _field("payment_term_code", width_pct=50),
    ],
    "pre_grid": [
        _column(
            50,
            _field("customer_name", bold=True),
            _field("customer_address_line1"),
            _field("customer_address_line2"),
            _field("customer_city"),
            _field("customer_postcode"),
        ),
        _column(
            50,
            _field("sales_order_number"),
            _field("warehouse_name"),
            _field("accounting_date", format="uk_long"),
            _field("status_label"),
        ),
    ],
    "grid": [
        {
            "type": "table",
            "source": "lines",
            "columns": [
                _text("product_sku", 12),
                _text("product_description", 26),
                _amount("quantity", 8),
                _text("uom_code", 6),
                _amount("unit_price", 10),
                _amount("discount_percent", 8),
                _amount("net_amount", 9),
                _amount("vat_rate_pct", 6),
                _amount("vat_amount", 7),
                _amount("gross_amount", 8),
            ],
        }
    ],
    "post_grid": [
        {
            "type": "table",
            "source": "charges",
            "columns": [
                _text("definition_name", 35),
                _amount("basis_quantity", 15),
                _amount("rate", 15),
                _amount("effective_amount", 15),
                _amount("vat_rate_pct", 10),
                _amount("vat_amount", 10),
            ],
        },
        {"type": "spacer", "height_mm": "4"},
        {
            "type": "totals",
            "width_pct": 50,
            "position": "right",
            "bold": True,
            "rows": [
                "line_net_total",
                "charge_net_total",
                "line_vat_total",
                "charge_vat_total",
                "grand_total",
            ],
        },
        _field("vat_by_rate_summary", show_label=False, size_pt=9),
    ],
    "document_footer": [
        _field("bank_details", show_label=False, size_pt=9),
        {
            "type": "text",
            "italic": True,
            "size_pt": 8,
            "text": "Please quote the invoice number on all correspondence.",
        },
    ],
    "page_footer": [
        _field("document_number", width_pct=50, show_label=False, size_pt=8),
        _field("page_number", width_pct=50, show_label=False, align="right", size_pt=8),
    ],
}


def _old_layouts() -> dict[str, dict[str, Any]]:
    return _filled_in(_FIRST_SECTIONS)


def _new_layouts() -> dict[str, dict[str, Any]]:
    order = context.script.get_revision("20261228_0065").module
    when_set = order._when_set
    on_an_invoice = {"field": "invoice_type_label", "op": "equals", "value": "Invoice"}
    not_issued = {"field": "status_label", "op": "not_equals", "value": "Issued"}
    has_bank_details = {"field": "bank_details", "op": "is_set", "value": None}

    sections = copy.deepcopy(context.script.get_revision("20261228_0063").module._SECTIONS)
    header = sections["document_header"]
    header[0] = _field("invoice_type_label", show_label=False, bold=True, size_pt=16)
    header[3] = _field("document_date", label="Date (tax point)", width_pct=50, format="uk_long")
    bill_to = order._address(
        "Bill to", "customer_name", "customer_address", when_set("customer_vat_number")
    )
    details = _column(
        36,
        when_set("original_invoice_number"),
        when_set("reference", label="Your reference"),
        when_set("sales_order_number", label="Our order"),
        _field("payment_term_code", visible_when=on_an_invoice),
        _field("due_date", label="Payment due", format="uk_long", visible_when=on_an_invoice),
        _field("currency_code"),
        _field("status_label", visible_when=not_issued),
    )
    delivered_to = order._address("Delivered to", "customer_name", "delivery_address")
    sections["pre_grid"] = [bill_to, delivered_to, details, order._space(6)]
    totals = next(block for block in sections["post_grid"] if block["type"] == "totals")
    totals["rows"][0] = "line_net_total"
    sections["document_footer"] = [
        order._space(8),
        when_set("payment_request", show_label=False, bold=True),
        order._space(2),
        {"type": "text", "bold": True, "text": "Bank details", "visible_when": has_bank_details},
        when_set("bank_details", show_label=False),
        when_set("payment_note", show_label=False),
        order._space(2),
        when_set("invoice_terms", show_label=False),
        order._space(2),
        _field("contact_line", show_label=False),
    ]
    return _filled_in(sections)


def _filled_in(sections: dict[str, list[dict[str, Any]]]) -> dict[str, dict[str, Any]]:
    """The layout as stored, with every default that ``sections`` leaves out."""
    full = context.script.get_revision("20261228_0063").module._full
    return {
        _SALES_INVOICE_ID: {
            "sections": {
                name: [full(block) for block in blocks] for name, blocks in sections.items()
            }
        }
    }


def _replace_unedited(old: dict[str, dict[str, Any]], new: dict[str, dict[str, Any]]) -> None:
    context.script.get_revision("20261228_0063").module._replace_unedited(old, new)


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
