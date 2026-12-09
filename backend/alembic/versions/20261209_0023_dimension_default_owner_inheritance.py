"""Dimension-default owners: product category and customer group (DIM-04).

Revision ID: 20261209_0023
Revises: 20261209_0022
Create Date: 2026-12-09

Widens the ``dimension_default.owner_type`` CHECK (``ck_dimension_default_
owner_type_allowed``, created by 0022) to allow ``product_category`` and
``customer_group`` alongside the original customer/supplier/product/
warehouse owners, so a product can inherit its category default and a
customer its group default when the record itself has none. No data
changes; the downgrade restores the 0022 CHECK (rows already carrying the
new owner types would then fail validation, as usual for a narrowing
downgrade).
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261209_0023"
down_revision: str | None = "20261209_0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CONSTRAINT = "ck_dimension_default_owner_type_allowed"
_OLD_OWNER_SQL = "'customer', 'supplier', 'product', 'warehouse'"
_NEW_OWNER_SQL = (
    "'customer', 'supplier', 'product', 'warehouse', 'product_category', 'customer_group'"
)


def upgrade() -> None:
    op.drop_constraint(_CONSTRAINT, "dimension_default", type_="check")
    op.create_check_constraint(
        _CONSTRAINT, "dimension_default", f"owner_type IN ({_NEW_OWNER_SQL})"
    )


def downgrade() -> None:
    op.drop_constraint(_CONSTRAINT, "dimension_default", type_="check")
    op.create_check_constraint(
        _CONSTRAINT, "dimension_default", f"owner_type IN ({_OLD_OWNER_SQL})"
    )
