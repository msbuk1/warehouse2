"""Where a purchase price came from (feature 41, slice 4, SIT-04).

Revision ID: 20261228_0071
Revises: 20261228_0070
Create Date: 2026-12-28

Adds ``price_source`` to purchase order lines and planned purchase order lines.
Existing lines stay NULL, which means the source was not recorded.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0071"
down_revision: str | None = "20261228_0070"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLES = ("purchase_order_line", "planned_purchase_order_line")


def upgrade() -> None:
    for table in _TABLES:
        op.add_column(table, sa.Column("price_source", sa.String(20), nullable=True))
        op.create_check_constraint(
            op.f(f"ck_{table}_price_source_allowed"),
            table,
            "price_source IN ('TYPED', 'SUPPLIER_ITEM', 'LAST_PURCHASE')",
        )


def downgrade() -> None:
    for table in reversed(_TABLES):
        op.drop_constraint(op.f(f"ck_{table}_price_source_allowed"), table, type_="check")
        op.drop_column(table, "price_source")
