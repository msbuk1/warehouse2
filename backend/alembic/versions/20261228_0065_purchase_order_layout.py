"""Purchase order details and default layout (feature 28).

Revision ID: 20261228_0065
Revises: 20261228_0064
Create Date: 2026-12-28

Adds the email address for supplier invoices and the location of the purchase
terms to the company document profile. The default purchase order gets the shared
document layout only where nobody has edited it: the stored layout must still be
the one revision 20261209_0030 wrote. The downgrade puts the old layout back.

The shared parts (header, charges, VAT summary, page footer) come from revision
20261228_0063, which froze them; only what a purchase order changes is here.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import context, op

# revision identifiers, used by Alembic.
revision: str = "20261228_0065"
down_revision: str | None = "20261228_0064"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PURCHASE_ORDER_ID = "fdea46c5-2e89-54fe-bff1-8d3ed580fae3"
_PROFILE_COLUMNS = (("accounts_payable_email", 255), ("purchase_terms_location", 300))


def _value(field: str, **extra: Any) -> dict[str, Any]:
    return {"type": "field", "field": field, **extra}


def _bare(field: str) -> dict[str, Any]:
    return _value(field, show_label=False)


def _when_set(field: str, **extra: Any) -> dict[str, Any]:
    rule = {"field": field, "op": "is_set", "value": None}
    return _value(field, visible_when=rule, **extra)


def _column(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {"type": "column", "width_pct": 32, "blocks": list(blocks)}


def _address(heading: str, name: str, address: str, *extra: dict[str, Any]) -> dict[str, Any]:
    title = {"type": "text", "bold": True, "text": heading}
    return _column(title, _bare(name), _bare(address), *extra)


def _space(height_mm: int) -> dict[str, Any]:
    return {"type": "spacer", "height_mm": str(height_mm)}


def _amount(field: str, width_pct: int, **extra: Any) -> dict[str, Any]:
    return {"field": field, "size_pt": 9, "align": "right", "width_pct": width_pct, **extra}


def _text(field: str, width_pct: int) -> dict[str, Any]:
    return {"field": field, "size_pt": 9, "width_pct": width_pct}


_PRE_GRID = [
    _address("Supplier", "supplier_name", "supplier_address"),
    _address("Deliver to", "warehouse_name", "warehouse_address"),
    _address(
        "Send invoices to",
        "company_name",
        "company_address",
        _when_set("accounts_payable_email", show_label=False),
    ),
    _space(4),
    _column(
        _when_set("reference", label="Our reference"),
        _when_set("buyer_name"),
        _when_set("buyer_email", show_label=False),
        _value("status_label"),
    ),
    _column(_when_set("payment_term_code"), _value("currency_code")),
    _space(6),
]
_LINE_COLUMNS = [
    _text("product_sku", 12),
    _text("product_description", 23),
    _amount("quantity", 7),
    _text("uom_code", 7),
    _amount("unit_cost", 11),
    _amount("net_amount", 11),
    _amount("vat_rate_pct", 8, format="pct_trimmed"),
    _amount("vat_amount", 10),
    _amount("gross_amount", 12),
    _amount("expected_date", 14, format="uk_long"),
]
_DOCUMENT_FOOTER = [
    _space(8),
    _when_set("authorised_line", show_label=False),
    _bare("closing_note"),
    _when_set("terms_line", show_label=False),
    _space(2),
    _bare("contact_line"),
]


def _old_layouts() -> dict[str, dict[str, Any]]:
    seeds = context.script.get_revision("20261209_0030").module
    return {_PURCHASE_ORDER_ID: seeds._NEW_LAYOUTS[_PURCHASE_ORDER_ID]}


def _new_layouts() -> dict[str, dict[str, Any]]:
    shared = context.script.get_revision("20261228_0063").module
    sections = copy.deepcopy(shared._SECTIONS)
    sections["document_header"][0]["text"] = "Purchase Order"
    sections["pre_grid"] = _PRE_GRID
    sections["grid"][0]["columns"] = _LINE_COLUMNS
    totals = next(block for block in sections["post_grid"] if block["type"] == "totals")
    totals["rows"][0] = "line_net_total"
    sections["document_footer"] = _DOCUMENT_FOOTER
    full = {name: [shared._full(block) for block in blocks] for name, blocks in sections.items()}
    return {_PURCHASE_ORDER_ID: {"sections": full}}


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
