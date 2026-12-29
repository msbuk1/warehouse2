"""Purchase orders keep what they took from the supplier item (feature 41, slice 5, SIT-05).

Revision ID: 20261228_0072
Revises: 20261228_0071
Create Date: 2026-12-28

Adds delivery terms and goods-in instructions to ``purchase_order``, and the
supplier part number and delivery terms to ``purchase_order_line``. Existing
orders stay blank: they were saved without them.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0072"
down_revision: str | None = "20261228_0071"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLES = ("purchase_order", "purchase_order_line")
_CHECKS = {
    "incoterm_complete": "(incoterm_code IS NULL) = (incoterm_version IS NULL)",
    "incoterm_location_present": (
        "incoterm_location IS NULL OR (incoterm_code IS NOT NULL "
        "AND length(btrim(incoterm_location)) > 0)"
    ),
}


def upgrade() -> None:
    for table in _TABLES:
        op.add_column(table, sa.Column("incoterm_code", sa.String(3), nullable=True))
        op.add_column(table, sa.Column("incoterm_version", sa.String(4), nullable=True))
        op.add_column(table, sa.Column("incoterm_location", sa.String(100), nullable=True))
        op.create_foreign_key(
            op.f(f"fk_{table}_incoterm"),
            table,
            "incoterm",
            ["incoterm_code", "incoterm_version"],
            ["code", "version"],
            ondelete="RESTRICT",
        )
        for check, condition in _CHECKS.items():
            op.create_check_constraint(op.f(f"ck_{table}_{check}"), table, condition)
    op.add_column(
        "purchase_order", sa.Column("goods_in_instructions", sa.String(500), nullable=True)
    )
    op.create_check_constraint(
        op.f("ck_purchase_order_goods_in_instructions_present"),
        "purchase_order",
        "goods_in_instructions IS NULL OR length(btrim(goods_in_instructions)) >= 1",
    )
    op.add_column(
        "purchase_order_line", sa.Column("supplier_part_number", sa.String(50), nullable=True)
    )
    op.create_check_constraint(
        op.f("ck_purchase_order_line_supplier_part_number_present"),
        "purchase_order_line",
        "supplier_part_number IS NULL OR length(btrim(supplier_part_number)) > 0",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_purchase_order_line_supplier_part_number_present"),
        "purchase_order_line",
        type_="check",
    )
    op.drop_column("purchase_order_line", "supplier_part_number")
    op.drop_constraint(
        op.f("ck_purchase_order_goods_in_instructions_present"), "purchase_order", type_="check"
    )
    op.drop_column("purchase_order", "goods_in_instructions")
    for table in reversed(_TABLES):
        for check in _CHECKS:
            op.drop_constraint(op.f(f"ck_{table}_{check}"), table, type_="check")
        op.drop_constraint(op.f(f"fk_{table}_incoterm"), table, type_="foreignkey")
        for column in ("incoterm_location", "incoterm_version", "incoterm_code"):
            op.drop_column(table, column)
