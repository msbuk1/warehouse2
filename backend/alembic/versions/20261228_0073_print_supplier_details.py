"""Supplier details on the default purchase order (feature 41, slice 6).

Revision ID: 20261228_0073
Revises: 20261228_0072
Create Date: 2026-12-28

Prints the order's delivery terms and goods-in instructions, and puts the supplier
part number and a line's own delivery terms under its description. Each prints only
when there is something to print. As in 20261228_0065, only a default that nobody
has edited changes, and the downgrade puts that revision's layout back.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from typing import Any

from alembic import context

# revision identifiers, used by Alembic.
revision: str = "20261228_0073"
down_revision: str | None = "20261228_0072"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The payment terms and currency column, and the instructions that go beside it.
_TERMS_POSITION = 5


def _old_layouts() -> dict[str, dict[str, Any]]:
    layouts: dict[str, dict[str, Any]] = context.script.get_revision(
        "20261228_0065"
    ).module._new_layouts()
    return layouts


def _new_layouts() -> dict[str, dict[str, Any]]:
    order = context.script.get_revision("20261228_0065").module
    full = context.script.get_revision("20261228_0063").module._full
    layouts = copy.deepcopy(_old_layouts())
    sections = layouts[order._PURCHASE_ORDER_ID]["sections"]

    pre_grid = sections["pre_grid"]
    pre_grid[_TERMS_POSITION]["blocks"].insert(1, full(order._when_set("delivery_terms")))
    instructions = {
        "type": "column",
        "width_pct": 36,
        "visible_when": {"field": "goods_in_instructions", "op": "is_set", "value": None},
        "blocks": [
            {"type": "text", "bold": True, "text": "Delivery instructions"},
            order._bare("goods_in_instructions"),
        ],
    }
    pre_grid.insert(_TERMS_POSITION + 1, full(instructions))

    columns = sections["grid"][0]["columns"]
    description = next(item for item in columns if item["field"] == "product_description")
    description.update(field="description_and_supplier_details", label="Description")
    return layouts


def _replace_unedited(old: dict[str, dict[str, Any]], new: dict[str, dict[str, Any]]) -> None:
    context.script.get_revision("20261228_0063").module._replace_unedited(old, new)


def upgrade() -> None:
    _replace_unedited(_old_layouts(), _new_layouts())


def downgrade() -> None:
    _replace_unedited(_new_layouts(), _old_layouts())
