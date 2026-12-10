"""Customer pricing (feature 14, O2C-07..15, ADR-0026).

Revision ID: 20261209_0026
Revises: 20261209_0025
Create Date: 2026-12-09

Adds ``price_list`` (unique name, validity, master-data audit columns so
records deactivate instead of deleting, X-20), ``price_list_line`` (unique
(price_list_id, product_id, min_qty) quantity break, min_qty > 0,
unit_price >= 0, line validity), ``customer_price`` (unique
(customer_id, product_id, min_qty), same ranges) and ``discount``
(scope_type PRODUCT/TYPE/CATEGORY with exactly the matching target id
set, discount_pct 0..100, validity). Also adds the nullable
``customer_group.default_price_list_id`` FK (one default price list per
group in v1, ADR-0026), indexed. The downgrade drops the column, its FK
and index, then the four pricing tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0026"
down_revision: str | None = "20261209_0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VALIDITY_SQL = "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from"
_SCOPE_CONSISTENT_SQL = (
    "(scope_type = 'PRODUCT' AND product_id IS NOT NULL "
    "AND product_type_id IS NULL AND category_id IS NULL) "
    "OR (scope_type = 'TYPE' AND product_type_id IS NOT NULL "
    "AND product_id IS NULL AND category_id IS NULL) "
    "OR (scope_type = 'CATEGORY' AND category_id IS NOT NULL "
    "AND product_id IS NULL AND product_type_id IS NULL)"
)


def _master_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    ]


def _master_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def upgrade() -> None:
    op.create_table(
        "price_list",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_master_columns(),
        *_master_checks("price_list"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_price_list_name_present"
        ),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_price_list_validity_range_consistent"),
        sa.PrimaryKeyConstraint("id", name="pk_price_list"),
        sa.UniqueConstraint("name", name="uq_price_list_name"),
    )

    op.create_table(
        "price_list_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("price_list_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_master_columns(),
        *_master_checks("price_list_line"),
        sa.CheckConstraint("line_number >= 1", name="ck_price_list_line_line_number_positive"),
        sa.CheckConstraint("min_qty > 0", name="ck_price_list_line_min_qty_positive"),
        sa.CheckConstraint("unit_price >= 0", name="ck_price_list_line_unit_price_non_negative"),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_price_list_line_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["price_list_id"],
            ["price_list.id"],
            name="fk_price_list_line_price_list_id_price_list",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_price_list_line_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_price_list_line"),
        sa.UniqueConstraint(
            "price_list_id", "product_id", "min_qty", name="uq_price_list_line_break"
        ),
    )
    op.create_index("ix_price_list_line_price_list_id", "price_list_line", ["price_list_id"])
    op.create_index("ix_price_list_line_product_id", "price_list_line", ["product_id"])

    op.create_table(
        "customer_price",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_master_columns(),
        *_master_checks("customer_price"),
        sa.CheckConstraint("min_qty > 0", name="ck_customer_price_min_qty_positive"),
        sa.CheckConstraint("unit_price >= 0", name="ck_customer_price_unit_price_non_negative"),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_customer_price_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name="fk_customer_price_customer_id_customer",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_customer_price_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer_price"),
        sa.UniqueConstraint("customer_id", "product_id", "min_qty", name="uq_customer_price_break"),
    )
    op.create_index("ix_customer_price_customer_id", "customer_price", ["customer_id"])
    op.create_index("ix_customer_price_product_id", "customer_price", ["product_id"])

    op.create_table(
        "discount",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scope_type", sa.String(length=10), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("product_type_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("category_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("discount_pct", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_master_columns(),
        *_master_checks("discount"),
        sa.CheckConstraint(
            "scope_type IN ('PRODUCT', 'TYPE', 'CATEGORY')",
            name="ck_discount_scope_type_allowed",
        ),
        sa.CheckConstraint(_SCOPE_CONSISTENT_SQL, name="ck_discount_scope_target_consistent"),
        sa.CheckConstraint(
            "discount_pct >= 0 AND discount_pct <= 100", name="ck_discount_discount_pct_range"
        ),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_discount_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_discount_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_type_id"],
            ["product_type.id"],
            name="fk_discount_product_type_id_product_type",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["category_id"],
            ["product_category.id"],
            name="fk_discount_category_id_product_category",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_discount"),
    )
    op.create_index("ix_discount_product_id", "discount", ["product_id"])
    op.create_index("ix_discount_product_type_id", "discount", ["product_type_id"])
    op.create_index("ix_discount_category_id", "discount", ["category_id"])
    op.create_index("ix_discount_scope_type", "discount", ["scope_type"])

    # One default price list per customer group in v1 (ADR-0026).
    op.add_column(
        "customer_group",
        sa.Column("default_price_list_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_customer_group_default_price_list_id_price_list",
        "customer_group",
        "price_list",
        ["default_price_list_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_customer_group_default_price_list_id", "customer_group", ["default_price_list_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_customer_group_default_price_list_id", table_name="customer_group")
    op.drop_constraint(
        "fk_customer_group_default_price_list_id_price_list",
        "customer_group",
        type_="foreignkey",
    )
    op.drop_column("customer_group", "default_price_list_id")
    op.drop_index("ix_discount_scope_type", table_name="discount")
    op.drop_index("ix_discount_category_id", table_name="discount")
    op.drop_index("ix_discount_product_type_id", table_name="discount")
    op.drop_index("ix_discount_product_id", table_name="discount")
    op.drop_table("discount")
    op.drop_index("ix_customer_price_product_id", table_name="customer_price")
    op.drop_index("ix_customer_price_customer_id", table_name="customer_price")
    op.drop_table("customer_price")
    op.drop_index("ix_price_list_line_product_id", table_name="price_list_line")
    op.drop_index("ix_price_list_line_price_list_id", table_name="price_list_line")
    op.drop_table("price_list_line")
    op.drop_table("price_list")
