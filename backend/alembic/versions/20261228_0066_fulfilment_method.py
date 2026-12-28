"""Fulfilment method settings object, customer default, order inheritance (feature 47 slice 1).

Revision ID: 20261228_0066
Revises: 20261228_0065
Create Date: 2026-12-28

Creates the ``fulfilment_method`` settings object (with the minimal
``despatch_method`` reference table it points at), seeds Standard, Service and
Manual allocation, adds the optional customer default, adds the company
default (seeded to Standard) and adds the required method reference plus
settings snapshot to sales orders, backfilling existing orders to the company
default (Standard). The downgrade drops the added columns and tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261228_0066"
down_revision: str | None = "20261228_0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STANDARD_ID = "119a358a-dbce-5b64-9c19-3a8b3805a239"
_SERVICE_ID = "204705db-a640-5a94-b676-eadea7cb45a1"
_MANUAL_ID = "ca1cba46-98f5-50c6-a2e6-22b14fcd08b7"

_MASTER_DATA_COLUMNS = (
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
)

_MASTER_DATA_CHECKS = (
    ("version_positive", "version >= 1"),
    ("created_by_present", "length(btrim(created_by)) > 0"),
    ("updated_by_present", "length(btrim(updated_by)) > 0"),
)


def upgrade() -> None:
    op.create_table(
        "despatch_method",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        *_MASTER_DATA_COLUMNS,
        *(
            sa.CheckConstraint(condition, name=op.f(f"ck_despatch_method_{name}"))
            for name, condition in _MASTER_DATA_CHECKS
        ),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30",
            name=op.f("ck_despatch_method_code_present"),
        ),
        sa.CheckConstraint("code = upper(code)", name=op.f("ck_despatch_method_code_uppercase")),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200",
            name=op.f("ck_despatch_method_name_present"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_despatch_method")),
        sa.UniqueConstraint("code", name="uq_despatch_method_code"),
    )

    op.create_table(
        "fulfilment_method",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column(
            "allocation_mode",
            sa.String(length=20),
            server_default=sa.text("'AUTOMATIC'"),
            nullable=False,
        ),
        sa.Column("ship_complete", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "non_stock_invoicing",
            sa.String(length=30),
            server_default=sa.text("'WITH_GOODS'"),
            nullable=False,
        ),
        sa.Column(
            "invoice_timing",
            sa.String(length=30),
            server_default=sa.text("'ON_DESPATCH'"),
            nullable=False,
        ),
        sa.Column("despatch_method_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("default_warehouse_id", postgresql.UUID(as_uuid=True), nullable=True),
        *_MASTER_DATA_COLUMNS,
        *(
            sa.CheckConstraint(condition, name=op.f(f"ck_fulfilment_method_{name}"))
            for name, condition in _MASTER_DATA_CHECKS
        ),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30",
            name=op.f("ck_fulfilment_method_code_present"),
        ),
        sa.CheckConstraint("code = upper(code)", name=op.f("ck_fulfilment_method_code_uppercase")),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200",
            name=op.f("ck_fulfilment_method_name_present"),
        ),
        sa.CheckConstraint(
            "allocation_mode IN ('AUTOMATIC', 'MANUAL')",
            name=op.f("ck_fulfilment_method_allocation_mode_allowed"),
        ),
        sa.CheckConstraint(
            "non_stock_invoicing IN ('STRAIGHT_TO_INVOICE', 'WITH_GOODS')",
            name=op.f("ck_fulfilment_method_non_stock_invoicing_allowed"),
        ),
        sa.CheckConstraint(
            "invoice_timing IN ('ON_DESPATCH', 'ON_ACKNOWLEDGEMENT')",
            name=op.f("ck_fulfilment_method_invoice_timing_allowed"),
        ),
        sa.ForeignKeyConstraint(
            ["despatch_method_id"],
            ["despatch_method.id"],
            name=op.f("fk_fulfilment_method_despatch_method_id_despatch_method"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["default_warehouse_id"],
            ["warehouse.id"],
            name=op.f("fk_fulfilment_method_default_warehouse_id_warehouse"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fulfilment_method")),
        sa.UniqueConstraint("code", name="uq_fulfilment_method_code"),
    )
    op.create_index(
        "ix_fulfilment_method_despatch_method_id",
        "fulfilment_method",
        ["despatch_method_id"],
    )
    op.create_index(
        "ix_fulfilment_method_default_warehouse_id",
        "fulfilment_method",
        ["default_warehouse_id"],
    )

    op.execute(
        "INSERT INTO fulfilment_method "
        "(id, code, name, allocation_mode, ship_complete, non_stock_invoicing, invoice_timing) "
        "VALUES "
        f"('{_STANDARD_ID}', 'STANDARD', 'Standard', 'AUTOMATIC', false, 'WITH_GOODS', "
        "'ON_DESPATCH'), "
        f"('{_SERVICE_ID}', 'SERVICE', 'Service', 'AUTOMATIC', false, "
        "'STRAIGHT_TO_INVOICE', 'ON_ACKNOWLEDGEMENT'), "
        f"('{_MANUAL_ID}', 'MANUAL', 'Manual allocation', 'MANUAL', false, 'WITH_GOODS', "
        "'ON_DESPATCH')"
    )

    # Company default method (FFM-01): existing settings row points at Standard.
    op.add_column(
        "company_accounting_setting",
        sa.Column(
            "default_fulfilment_method_id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text(f"'{_STANDARD_ID}'::uuid"),
            nullable=False,
        ),
    )
    op.execute(
        "UPDATE company_accounting_setting SET default_fulfilment_method_id = "
        f"'{_STANDARD_ID}'::uuid"
    )
    op.create_foreign_key(
        "fk_cas_default_fulfilment_method_id_fulfilment_method",
        "company_accounting_setting",
        "fulfilment_method",
        ["default_fulfilment_method_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_cas_default_fulfilment_method_id",
        "company_accounting_setting",
        ["default_fulfilment_method_id"],
    )

    # Optional customer default fulfilment method.
    op.add_column(
        "customer",
        sa.Column("fulfilment_method_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        op.f("fk_customer_fulfilment_method_id_fulfilment_method"),
        "customer",
        "fulfilment_method",
        ["fulfilment_method_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_customer_fulfilment_method_id", "customer", ["fulfilment_method_id"])

    # Required sales order method reference plus its entry-time settings snapshot.
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_method_id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text(f"'{_STANDARD_ID}'::uuid"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_method_code",
            sa.String(length=30),
            server_default=sa.text("'STANDARD'"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_method_name",
            sa.String(length=200),
            server_default=sa.text("'Standard'"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_allocation_mode",
            sa.String(length=20),
            server_default=sa.text("'AUTOMATIC'"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_ship_complete",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_non_stock_invoicing",
            sa.String(length=30),
            server_default=sa.text("'WITH_GOODS'"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column(
            "fulfilment_invoice_timing",
            sa.String(length=30),
            server_default=sa.text("'ON_DESPATCH'"),
            nullable=False,
        ),
    )
    op.add_column(
        "sales_order",
        sa.Column("fulfilment_despatch_method_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "sales_order",
        sa.Column("fulfilment_default_warehouse_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    # Backfill existing orders to the company default (Standard out of the box).
    op.execute(
        "UPDATE sales_order o SET "
        "fulfilment_method_id = cs.default_fulfilment_method_id, "
        "fulfilment_method_code = fm.code, "
        "fulfilment_method_name = fm.name, "
        "fulfilment_allocation_mode = fm.allocation_mode, "
        "fulfilment_ship_complete = fm.ship_complete, "
        "fulfilment_non_stock_invoicing = fm.non_stock_invoicing, "
        "fulfilment_invoice_timing = fm.invoice_timing, "
        "fulfilment_despatch_method_id = fm.despatch_method_id, "
        "fulfilment_default_warehouse_id = fm.default_warehouse_id "
        "FROM company_accounting_setting cs "
        "JOIN fulfilment_method fm ON fm.id = cs.default_fulfilment_method_id "
        "WHERE cs.id = 1"
    )
    for name, condition in (
        (
            "fulfilment_method_code_present",
            "length(btrim(fulfilment_method_code)) BETWEEN 1 AND 30",
        ),
        (
            "fulfilment_method_name_present",
            "length(btrim(fulfilment_method_name)) BETWEEN 1 AND 200",
        ),
        (
            "fulfilment_allocation_mode_allowed",
            "fulfilment_allocation_mode IN ('AUTOMATIC', 'MANUAL')",
        ),
        (
            "fulfilment_non_stock_invoicing_allowed",
            "fulfilment_non_stock_invoicing IN ('STRAIGHT_TO_INVOICE', 'WITH_GOODS')",
        ),
        (
            "fulfilment_invoice_timing_allowed",
            "fulfilment_invoice_timing IN ('ON_DESPATCH', 'ON_ACKNOWLEDGEMENT')",
        ),
    ):
        op.create_check_constraint(f"ck_sales_order_{name}", "sales_order", condition)
    op.create_foreign_key(
        op.f("fk_sales_order_fulfilment_method_id_fulfilment_method"),
        "sales_order",
        "fulfilment_method",
        ["fulfilment_method_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        op.f("fk_sales_order_fulfilment_despatch_method_id_despatch_method"),
        "sales_order",
        "despatch_method",
        ["fulfilment_despatch_method_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        op.f("fk_sales_order_fulfilment_default_warehouse_id_warehouse"),
        "sales_order",
        "warehouse",
        ["fulfilment_default_warehouse_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_sales_order_fulfilment_method_id", "sales_order", ["fulfilment_method_id"])
    op.create_index(
        "ix_sales_order_fulfilment_despatch_method_id",
        "sales_order",
        ["fulfilment_despatch_method_id"],
    )
    op.create_index(
        "ix_sales_order_fulfilment_default_warehouse_id",
        "sales_order",
        ["fulfilment_default_warehouse_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_sales_order_fulfilment_default_warehouse_id", table_name="sales_order")
    op.drop_index("ix_sales_order_fulfilment_despatch_method_id", table_name="sales_order")
    op.drop_index("ix_sales_order_fulfilment_method_id", table_name="sales_order")
    op.drop_constraint(
        op.f("fk_sales_order_fulfilment_default_warehouse_id_warehouse"),
        "sales_order",
        type_="foreignkey",
    )
    op.drop_constraint(
        op.f("fk_sales_order_fulfilment_despatch_method_id_despatch_method"),
        "sales_order",
        type_="foreignkey",
    )
    op.drop_constraint(
        op.f("fk_sales_order_fulfilment_method_id_fulfilment_method"),
        "sales_order",
        type_="foreignkey",
    )
    for name in (
        "fulfilment_invoice_timing_allowed",
        "fulfilment_non_stock_invoicing_allowed",
        "fulfilment_allocation_mode_allowed",
        "fulfilment_method_name_present",
        "fulfilment_method_code_present",
    ):
        op.drop_constraint(f"ck_sales_order_{name}", "sales_order", type_="check")
    for column in (
        "fulfilment_default_warehouse_id",
        "fulfilment_despatch_method_id",
        "fulfilment_invoice_timing",
        "fulfilment_non_stock_invoicing",
        "fulfilment_ship_complete",
        "fulfilment_allocation_mode",
        "fulfilment_method_name",
        "fulfilment_method_code",
        "fulfilment_method_id",
    ):
        op.drop_column("sales_order", column)

    op.drop_index("ix_customer_fulfilment_method_id", table_name="customer")
    op.drop_constraint(
        op.f("fk_customer_fulfilment_method_id_fulfilment_method"),
        "customer",
        type_="foreignkey",
    )
    op.drop_column("customer", "fulfilment_method_id")

    op.drop_index("ix_cas_default_fulfilment_method_id", table_name="company_accounting_setting")
    op.drop_constraint(
        "fk_cas_default_fulfilment_method_id_fulfilment_method",
        "company_accounting_setting",
        type_="foreignkey",
    )
    op.drop_column("company_accounting_setting", "default_fulfilment_method_id")

    op.drop_index("ix_fulfilment_method_default_warehouse_id", table_name="fulfilment_method")
    op.drop_index("ix_fulfilment_method_despatch_method_id", table_name="fulfilment_method")
    op.drop_table("fulfilment_method")
    op.drop_table("despatch_method")
