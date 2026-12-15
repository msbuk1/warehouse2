"""Forecasting and reorder suggestions (feature 18, chunk 1).

Revision ID: 20261215_0038
Revises: 20261214_0037
Create Date: 2026-12-15

Adds the planning values to ``product_warehouse`` (reorder point,
safety stock, MOQ, order multiple, lead time, planning method;
P2I-03/P2I-05), the ``demand_forecast`` table unique per
product/warehouse/period (P2I-01, DEC-12) and the
``reorder_suggestion`` snapshot table with a partial unique index for
the live (OPEN/SUPPRESSED) row per product/warehouse (P2I-09..11).
Existing ``product_warehouse`` rows are not backfilled beyond the
column defaults (null reorder point, zero safety/MOQ, MANUAL): an
incomplete manual policy is saved as such and skipped by generation.
Permission catalogue rows are NOT seeded here: the identity seed syncs
them from ``identity/policy.py`` (catalogue 2026-12-13.8).

Downgrade drops the new tables, indexes, checks and columns.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261215_0038"
down_revision: str | None = "20261214_0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Planning values on the existing product/warehouse row (P2I-03).
    op.add_column("product_warehouse", sa.Column("reorder_point", sa.Numeric(18, 4), nullable=True))
    op.add_column(
        "product_warehouse",
        sa.Column(
            "safety_stock",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "product_warehouse",
        sa.Column("moq", sa.Numeric(18, 4), server_default=sa.text("0"), nullable=False),
    )
    op.add_column(
        "product_warehouse", sa.Column("order_multiple", sa.Numeric(18, 4), nullable=True)
    )
    op.add_column("product_warehouse", sa.Column("lead_time_days", sa.Integer(), nullable=True))
    op.add_column(
        "product_warehouse",
        sa.Column(
            "planning_method",
            sa.Text(),
            server_default=sa.text("'MANUAL'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_product_warehouse_planning_method_allowed",
        "product_warehouse",
        "planning_method IN ('MANUAL', 'CALCULATED')",
    )
    op.create_check_constraint(
        "ck_product_warehouse_safety_stock_non_negative",
        "product_warehouse",
        "safety_stock >= 0",
    )
    op.create_check_constraint(
        "ck_product_warehouse_moq_non_negative", "product_warehouse", "moq >= 0"
    )
    op.create_check_constraint(
        "ck_product_warehouse_reorder_point_non_negative",
        "product_warehouse",
        "reorder_point IS NULL OR reorder_point >= 0",
    )
    op.create_check_constraint(
        "ck_product_warehouse_order_multiple_positive",
        "product_warehouse",
        "order_multiple IS NULL OR order_multiple > 0",
    )
    op.create_check_constraint(
        "ck_product_warehouse_lead_time_days_at_least_one",
        "product_warehouse",
        "lead_time_days IS NULL OR lead_time_days >= 1",
    )
    op.create_check_constraint(
        "ck_product_warehouse_manual_safety_within_reorder_point",
        "product_warehouse",
        "planning_method <> 'MANUAL' OR reorder_point IS NULL OR safety_stock <= reorder_point",
    )
    op.create_table(
        "demand_forecast",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("product_id", sa.UUID(), nullable=False),
        sa.Column("warehouse_id", sa.UUID(), nullable=False),
        sa.Column("period_type", sa.String(length=10), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("quantity", sa.Numeric(18, 4), nullable=False),
        sa.Column("confidence", sa.Integer(), nullable=True),
        sa.Column("source", sa.String(length=20), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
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
            "confidence IS NULL OR (confidence >= 0 AND confidence <= 100)",
            name=op.f("ck_demand_forecast_confidence_range"),
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_demand_forecast_created_by_present"),
        ),
        sa.CheckConstraint(
            "period_type IN ('MONTH', 'WEEK')",
            name=op.f("ck_demand_forecast_period_type_allowed"),
        ),
        sa.CheckConstraint("quantity >= 0", name=op.f("ck_demand_forecast_quantity_non_negative")),
        sa.CheckConstraint(
            "source IN ('MANUAL', 'STATISTICAL', 'PROMOTIONAL')",
            name=op.f("ck_demand_forecast_source_allowed"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_demand_forecast_updated_by_present"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_demand_forecast_version_positive")),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name=op.f("fk_demand_forecast_product_id_product"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name=op.f("fk_demand_forecast_warehouse_id_warehouse"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_demand_forecast")),
        sa.UniqueConstraint(
            "product_id",
            "warehouse_id",
            "period_type",
            "period_start",
            name="uq_demand_forecast_product_warehouse_period",
        ),
    )
    op.create_index(
        "ix_demand_forecast_period_start", "demand_forecast", ["period_start"], unique=False
    )
    op.create_index(
        "ix_demand_forecast_warehouse_id", "demand_forecast", ["warehouse_id"], unique=False
    )
    op.create_table(
        "reorder_suggestion",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("product_id", sa.UUID(), nullable=False),
        sa.Column("warehouse_id", sa.UUID(), nullable=False),
        sa.Column("supplier_id", sa.UUID(), nullable=True),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'OPEN'"),
            nullable=False,
        ),
        sa.Column("suppression_reason", sa.String(length=30), nullable=True),
        sa.Column("sellable_on_hand", sa.Numeric(18, 4), nullable=False),
        sa.Column("allocated", sa.Numeric(18, 4), nullable=False),
        sa.Column("backordered", sa.Numeric(18, 4), nullable=False),
        sa.Column("committed", sa.Numeric(18, 4), nullable=False),
        sa.Column("on_order", sa.Numeric(18, 4), nullable=False),
        sa.Column("inventory_position", sa.Numeric(18, 4), nullable=False),
        sa.Column("rop_used", sa.Numeric(18, 4), nullable=True),
        sa.Column("safety_stock", sa.Numeric(18, 4), nullable=False),
        sa.Column("moq", sa.Numeric(18, 4), nullable=False),
        sa.Column("order_multiple", sa.Numeric(18, 4), nullable=True),
        sa.Column("lead_time_days", sa.Integer(), nullable=True),
        sa.Column("forecast_period_type", sa.String(length=10), nullable=True),
        sa.Column("forecast_period_start", sa.Date(), nullable=True),
        sa.Column("forecast_quantity", sa.Numeric(18, 4), nullable=True),
        sa.Column("recommended_qty", sa.Numeric(18, 4), nullable=True),
        sa.Column(
            "generated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "generated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column("horizon_as_at", sa.Date(), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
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
            "allocated >= 0", name=op.f("ck_reorder_suggestion_allocated_non_negative")
        ),
        sa.CheckConstraint(
            "backordered >= 0", name=op.f("ck_reorder_suggestion_backordered_non_negative")
        ),
        sa.CheckConstraint(
            "committed >= 0", name=op.f("ck_reorder_suggestion_committed_non_negative")
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_reorder_suggestion_created_by_present"),
        ),
        sa.CheckConstraint(
            "forecast_period_type IS NULL OR forecast_period_type IN ('MONTH', 'WEEK')",
            name=op.f("ck_reorder_suggestion_forecast_period_type_allowed"),
        ),
        sa.CheckConstraint(
            "forecast_quantity IS NULL OR forecast_quantity >= 0",
            name=op.f("ck_reorder_suggestion_forecast_quantity_non_negative"),
        ),
        sa.CheckConstraint(
            "length(btrim(generated_by)) > 0",
            name=op.f("ck_reorder_suggestion_generated_by_present"),
        ),
        sa.CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 1",
            name=op.f("ck_reorder_suggestion_lead_time_days_at_least_one"),
        ),
        sa.CheckConstraint("moq >= 0", name=op.f("ck_reorder_suggestion_moq_non_negative")),
        sa.CheckConstraint(
            "on_order >= 0", name=op.f("ck_reorder_suggestion_on_order_non_negative")
        ),
        sa.CheckConstraint(
            "order_multiple IS NULL OR order_multiple > 0",
            name=op.f("ck_reorder_suggestion_order_multiple_positive"),
        ),
        sa.CheckConstraint(
            "recommended_qty IS NULL OR recommended_qty >= 0",
            name=op.f("ck_reorder_suggestion_recommended_qty_non_negative"),
        ),
        sa.CheckConstraint(
            "rop_used IS NULL OR rop_used >= 0",
            name=op.f("ck_reorder_suggestion_rop_used_non_negative"),
        ),
        sa.CheckConstraint(
            "safety_stock >= 0",
            name=op.f("ck_reorder_suggestion_safety_stock_non_negative"),
        ),
        sa.CheckConstraint(
            "sellable_on_hand >= 0",
            name=op.f("ck_reorder_suggestion_sellable_on_hand_non_negative"),
        ),
        sa.CheckConstraint(
            "status IN ('OPEN', 'SUPPRESSED', 'REVIEWED', 'CONVERTED')",
            name=op.f("ck_reorder_suggestion_status_allowed"),
        ),
        sa.CheckConstraint(
            "suppression_reason IS NULL OR suppression_reason IN "
            "('OPEN_PO_COVERS_GAP', 'PLANNED_PO_ACTIVE')",
            name=op.f("ck_reorder_suggestion_suppression_reason_allowed"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_reorder_suggestion_updated_by_present"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_reorder_suggestion_version_positive")),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name=op.f("fk_reorder_suggestion_product_id_product"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name=op.f("fk_reorder_suggestion_supplier_id_supplier"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name=op.f("fk_reorder_suggestion_warehouse_id_warehouse"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reorder_suggestion")),
    )
    op.create_index(
        "ix_reorder_suggestion_product_id", "reorder_suggestion", ["product_id"], unique=False
    )
    op.create_index(
        "ix_reorder_suggestion_supplier_warehouse",
        "reorder_suggestion",
        ["supplier_id", "warehouse_id"],
        unique=False,
    )
    op.create_index(
        "ix_reorder_suggestion_warehouse_id",
        "reorder_suggestion",
        ["warehouse_id"],
        unique=False,
    )
    op.create_index(
        "uq_reorder_suggestion_open_product_warehouse",
        "reorder_suggestion",
        ["product_id", "warehouse_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('OPEN', 'SUPPRESSED')"),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_reorder_suggestion_open_product_warehouse",
        table_name="reorder_suggestion",
        postgresql_where=sa.text("status IN ('OPEN', 'SUPPRESSED')"),
    )
    op.drop_index("ix_reorder_suggestion_warehouse_id", table_name="reorder_suggestion")
    op.drop_index("ix_reorder_suggestion_supplier_warehouse", table_name="reorder_suggestion")
    op.drop_index("ix_reorder_suggestion_product_id", table_name="reorder_suggestion")
    op.drop_table("reorder_suggestion")
    op.drop_index("ix_demand_forecast_warehouse_id", table_name="demand_forecast")
    op.drop_index("ix_demand_forecast_period_start", table_name="demand_forecast")
    op.drop_table("demand_forecast")
    op.drop_constraint(
        "ck_product_warehouse_manual_safety_within_reorder_point",
        "product_warehouse",
        type_="check",
    )
    op.drop_constraint(
        "ck_product_warehouse_lead_time_days_at_least_one", "product_warehouse", type_="check"
    )
    op.drop_constraint(
        "ck_product_warehouse_order_multiple_positive", "product_warehouse", type_="check"
    )
    op.drop_constraint(
        "ck_product_warehouse_reorder_point_non_negative", "product_warehouse", type_="check"
    )
    op.drop_constraint("ck_product_warehouse_moq_non_negative", "product_warehouse", type_="check")
    op.drop_constraint(
        "ck_product_warehouse_safety_stock_non_negative", "product_warehouse", type_="check"
    )
    op.drop_constraint(
        "ck_product_warehouse_planning_method_allowed", "product_warehouse", type_="check"
    )
    op.drop_column("product_warehouse", "planning_method")
    op.drop_column("product_warehouse", "lead_time_days")
    op.drop_column("product_warehouse", "order_multiple")
    op.drop_column("product_warehouse", "moq")
    op.drop_column("product_warehouse", "safety_stock")
    op.drop_column("product_warehouse", "reorder_point")
