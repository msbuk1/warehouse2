"""Product, UoM and warehouse master data (X-04, X-20, P2I-26, P2I-35).

Revision ID: 20261206_0013
Revises: 20261206_0012
Create Date: 2026-12-07

All five tables are new and therefore empty, so foreign keys and checks are
added inside ``CREATE TABLE`` and validated immediately: the ``NOT VALID`` /
``VALIDATE`` split protects existing rows from a long scan, which does not
apply here. Indexes are likewise created normally because there is no existing
table to lock; the skill's concurrent-index rule applies to indexes added to
populated tables. Every foreign key has a supporting index, either directly or
as the leftmost column of a unique constraint.

Location codes are unique **per warehouse** (``UNIQUE (warehouse_id, code)``),
matching the service check; the same aisle/shelf label may exist in another
warehouse. The virtual-location partial index supports the sellable-stock
predicate (``is_active AND NOT is_virtual``).

The baseline UoMs ``EA`` (0 dp) and ``KG`` (3 dp) are inserted with
``ON CONFLICT (code) DO NOTHING`` so a fresh database can create products and
re-running the statement is idempotent.

The revision is reversible: the downgrade drops the five tables in dependency
order.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0013"
down_revision: str | None = "20261206_0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BASELINE_UOMS = """
INSERT INTO uom (id, code, description, precision, created_by, updated_by)
VALUES
    ('00000000-0000-0000-0000-0000000000ea', 'EA', 'Each', 0, 'system', 'system'),
    ('00000000-0000-0000-0000-0000000000eb', 'KG', 'Kilogram', 3, 'system', 'system')
ON CONFLICT (code) DO NOTHING
"""


def _master_data_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def upgrade() -> None:
    op.create_table(
        "uom",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("precision", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("base_uom_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("conversion_factor", sa.Numeric(18, 4), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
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
        *_master_data_checks("uom"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="ck_uom_code_present"),
        sa.CheckConstraint("code = upper(code)", name="ck_uom_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(description)) BETWEEN 1 AND 200",
            name="ck_uom_description_present",
        ),
        sa.CheckConstraint("precision BETWEEN 0 AND 4", name="ck_uom_precision_range"),
        sa.CheckConstraint(
            "(base_uom_id IS NULL AND conversion_factor IS NULL) OR "
            "(base_uom_id IS NOT NULL AND conversion_factor > 0)",
            name="ck_uom_conversion_consistent",
        ),
        sa.ForeignKeyConstraint(
            ["base_uom_id"],
            ["uom.id"],
            name="fk_uom_base_uom_id_uom",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_uom"),
        sa.UniqueConstraint("code", name="uq_uom_code"),
    )
    op.create_index("ix_uom_base_uom_id", "uom", ["base_uom_id"])

    op.create_table(
        "product",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("sku", sa.String(length=40), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("category", sa.String(length=50), nullable=True),
        sa.Column("uom_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("retail_price", sa.Numeric(18, 4), server_default=sa.text("0"), nullable=False),
        sa.Column("wac", sa.Numeric(18, 4), server_default=sa.text("0"), nullable=False),
        sa.Column("lead_time_days", sa.Integer(), nullable=False),
        sa.Column(
            "unit_weight_kg",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "unit_volume_m3",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("lot_tracked", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("lot_policy", sa.String(length=10), nullable=True),
        sa.Column(
            "serial_tracked",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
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
        *_master_data_checks("product"),
        sa.CheckConstraint("length(btrim(sku)) BETWEEN 1 AND 40", name="ck_product_sku_present"),
        sa.CheckConstraint(
            "length(btrim(description)) BETWEEN 1 AND 200",
            name="ck_product_description_present",
        ),
        sa.CheckConstraint(
            "category IS NULL OR length(btrim(category)) BETWEEN 1 AND 50",
            name="ck_product_category_present",
        ),
        sa.CheckConstraint("retail_price >= 0", name="ck_product_retail_price_non_negative"),
        sa.CheckConstraint("wac >= 0", name="ck_product_wac_non_negative"),
        sa.CheckConstraint("lead_time_days > 0", name="ck_product_lead_time_positive"),
        sa.CheckConstraint("unit_weight_kg >= 0", name="ck_product_weight_non_negative"),
        sa.CheckConstraint("unit_volume_m3 >= 0", name="ck_product_volume_non_negative"),
        sa.CheckConstraint(
            "NOT (lot_tracked AND serial_tracked)", name="ck_product_tracking_exclusive"
        ),
        sa.CheckConstraint(
            "(lot_tracked AND lot_policy IN ('FEFO', 'FIFO')) OR "
            "(NOT lot_tracked AND lot_policy IS NULL)",
            name="ck_product_lot_policy_consistent",
        ),
        sa.ForeignKeyConstraint(
            ["uom_id"],
            ["uom.id"],
            name="fk_product_uom_id_uom",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_product"),
        sa.UniqueConstraint("sku", name="uq_product_sku"),
    )
    op.create_index("ix_product_uom_id", "product", ["uom_id"])
    op.create_index("ix_product_category", "product", ["category"])

    op.create_table(
        "warehouse",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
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
        *_master_data_checks("warehouse"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_warehouse_code_present"
        ),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_warehouse_name_present"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_warehouse"),
        sa.UniqueConstraint("code", name="uq_warehouse_code"),
    )

    op.create_table(
        "location",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("warehouse_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=True),
        sa.Column("zone", sa.String(length=20), nullable=True),
        sa.Column("rack", sa.String(length=20), nullable=True),
        sa.Column("shelf", sa.String(length=20), nullable=True),
        sa.Column("capacity_weight_kg", sa.Numeric(18, 4), nullable=True),
        sa.Column("capacity_volume_m3", sa.Numeric(18, 4), nullable=True),
        sa.Column("is_virtual", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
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
        *_master_data_checks("location"),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="ck_location_code_present"),
        sa.CheckConstraint(
            "capacity_weight_kg IS NULL OR capacity_weight_kg >= 0",
            name="ck_location_capacity_weight_non_negative",
        ),
        sa.CheckConstraint(
            "capacity_volume_m3 IS NULL OR capacity_volume_m3 >= 0",
            name="ck_location_capacity_volume_non_negative",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name="fk_location_warehouse_id_warehouse",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_location"),
        sa.UniqueConstraint("warehouse_id", "code", name="uq_location_warehouse_id_code"),
    )
    op.create_index(
        "ix_location_sellable",
        "location",
        ["warehouse_id"],
        postgresql_where=sa.text("is_active AND NOT is_virtual"),
    )

    op.create_table(
        "product_warehouse",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("warehouse_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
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
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name="ck_product_warehouse_created_by_present",
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name="ck_product_warehouse_updated_by_present",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_product_warehouse_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name="fk_product_warehouse_warehouse_id_warehouse",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_product_warehouse"),
        sa.UniqueConstraint(
            "product_id",
            "warehouse_id",
            name="uq_product_warehouse_product_id_warehouse_id",
        ),
    )
    op.create_index("ix_product_warehouse_warehouse_id", "product_warehouse", ["warehouse_id"])

    op.execute(_BASELINE_UOMS)


def downgrade() -> None:
    op.drop_table("product_warehouse")
    op.drop_table("location")
    op.drop_table("warehouse")
    op.drop_table("product")
    op.drop_table("uom")
