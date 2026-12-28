"""Supplier part number, price currency and price permission (feature 41, slice 1).

Revision ID: 20261228_0068
Revises: 20261228_0067
Create Date: 2026-12-28

Grows ``item_supplier`` into the supplier item: the supplier's own part number,
and a currency code that stays GBP until feature 32 opens it.

Changing an agreed price now needs its own permission. Every role and user that
can edit products today is given it, so nobody loses access. A new database has
no permissions yet and gets it from the identity seed.

The downgrade drops the part numbers and the permission with its grants.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0068"
down_revision: str | None = "20261228_0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("item_supplier", sa.Column("supplier_part_number", sa.String(50), nullable=True))
    op.add_column(
        "item_supplier",
        sa.Column("currency_code", sa.String(3), nullable=False, server_default=sa.text("'GBP'")),
    )
    op.create_check_constraint(
        op.f("ck_item_supplier_supplier_part_number_present"),
        "item_supplier",
        "supplier_part_number IS NULL OR length(btrim(supplier_part_number)) > 0",
    )
    op.create_check_constraint(
        op.f("ck_item_supplier_currency_code_gbp"), "item_supplier", "currency_code = 'GBP'"
    )

    op.execute(
        """
        INSERT INTO permission (code, domain, name, description)
        SELECT 'catalog:supplier-price:edit', 'catalog', 'Change agreed purchase prices',
               'Set, change or clear the price agreed with a supplier for a product.'
        FROM permission WHERE code = 'catalog:product:edit'
        ON CONFLICT DO NOTHING
        """
    )
    op.execute(
        """
        INSERT INTO role_permission (role_id, permission_code)
        SELECT role_id, 'catalog:supplier-price:edit'
        FROM role_permission WHERE permission_code = 'catalog:product:edit'
        ON CONFLICT DO NOTHING
        """
    )
    op.execute(
        """
        INSERT INTO user_permission (user_id, permission_code, granted_by, reason)
        SELECT user_id, 'catalog:supplier-price:edit', granted_by, reason
        FROM user_permission WHERE permission_code = 'catalog:product:edit'
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute("DELETE FROM permission WHERE code = 'catalog:supplier-price:edit'")
    op.drop_constraint(op.f("ck_item_supplier_currency_code_gbp"), "item_supplier", type_="check")
    op.drop_constraint(
        op.f("ck_item_supplier_supplier_part_number_present"), "item_supplier", type_="check"
    )
    op.drop_column("item_supplier", "currency_code")
    op.drop_column("item_supplier", "supplier_part_number")
