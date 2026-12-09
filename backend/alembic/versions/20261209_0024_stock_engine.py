"""Stock engine tables (feature 07, P2I-17..21, P2I-25, R2R-43/46/47).

Revision ID: 20261209_0024
Revises: 20261209_0023
Create Date: 2026-12-09

Adds ``inventory_balance`` (unique per product/location, allocated never
negative), ``stock_document`` (posted documents with the
``POSTED -> REVERSED`` lifecycle and the ADJUST reason check),
``stock_document_line`` (with the 06D JSONB dimension map) and the
append-only ``stock_log``. The log carries a plain-UUID ``lot_id`` with no
foreign key until feature 08 adds the lot table, and a PL/pgSQL trigger
mirroring migration 0004's ``audit_event`` guard blocks UPDATE/DELETE for
every connection (TRUNCATE stays available for test fixtures). The
downgrade drops the trigger, function and all four tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0024"
down_revision: str | None = "20261209_0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _actor_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
    ]


def _actor_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def _timestamp_columns() -> list[sa.Column]:
    return [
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


def upgrade() -> None:
    op.create_table(
        "stock_document",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_number", sa.String(length=30), nullable=False),
        sa.Column("document_type", sa.String(length=10), nullable=False),
        sa.Column(
            "status", sa.String(length=10), server_default=sa.text("'POSTED'"), nullable=False
        ),
        sa.Column("reverses_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reversed_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("warehouse_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_type", sa.String(length=30), nullable=True),
        sa.Column("source_id", sa.String(length=100), nullable=True),
        sa.Column("reason", sa.String(length=255), nullable=True),
        sa.Column("journal_entry_id", postgresql.UUID(as_uuid=True), nullable=True),
        *_actor_columns(),
        *_timestamp_columns(),
        *_actor_checks("stock_document"),
        sa.CheckConstraint(
            "document_type IN ('IN', 'OUT', 'MOVE', 'ADJUST')",
            name="ck_stock_document_document_type_allowed",
        ),
        sa.CheckConstraint(
            "status IN ('POSTED', 'REVERSED')", name="ck_stock_document_status_allowed"
        ),
        sa.CheckConstraint(
            "document_type != 'ADJUST' OR length(btrim(reason)) > 0",
            name="ck_stock_document_adjust_reason_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_stock_document"),
        sa.UniqueConstraint("document_number", name="uq_stock_document_document_number"),
        sa.ForeignKeyConstraint(
            ["reverses_id"],
            ["stock_document.id"],
            name="fk_stock_document_reverses_id_stock_document",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["reversed_by_id"],
            ["stock_document.id"],
            name="fk_stock_document_reversed_by_id_stock_document",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name="fk_stock_document_warehouse_id_warehouse",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["journal_entry_id"],
            ["journal_entry.id"],
            name="fk_stock_document_journal_entry_id_journal_entry",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_stock_document_warehouse_id", "stock_document", ["warehouse_id"])
    op.create_index("ix_stock_document_status", "stock_document", ["status"])
    op.create_index("ix_stock_document_reverses_id", "stock_document", ["reverses_id"])
    op.create_index("ix_stock_document_reversed_by_id", "stock_document", ["reversed_by_id"])
    op.create_index("ix_stock_document_journal_entry_id", "stock_document", ["journal_entry_id"])
    op.create_index("ix_stock_document_source", "stock_document", ["source_type", "source_id"])

    op.create_table(
        "inventory_balance",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("location_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "on_hand",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "allocated",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        *_actor_columns(),
        *_timestamp_columns(),
        *_actor_checks("inventory_balance"),
        sa.CheckConstraint("allocated >= 0", name="ck_inventory_balance_allocated_non_negative"),
        sa.PrimaryKeyConstraint("id", name="pk_inventory_balance"),
        sa.UniqueConstraint(
            "product_id", "location_id", name="uq_inventory_balance_product_id_location_id"
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_inventory_balance_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["location.id"],
            name="fk_inventory_balance_location_id_location",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_inventory_balance_product_id", "inventory_balance", ["product_id"])
    op.create_index("ix_inventory_balance_location_id", "inventory_balance", ["location_id"])

    op.create_table(
        "stock_document_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("stock_document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_location_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("destination_location_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("quantity", sa.Numeric(18, 4), nullable=False),
        sa.Column("counted_quantity", sa.Numeric(18, 4), nullable=True),
        sa.Column("unit_cost", sa.Numeric(18, 4), nullable=True),
        sa.Column("lot_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("dimensions", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        *_timestamp_columns(),
        sa.CheckConstraint("line_number > 0", name="ck_stock_document_line_line_number_positive"),
        sa.CheckConstraint("quantity >= 0", name="ck_stock_document_line_quantity_non_negative"),
        sa.CheckConstraint(
            "counted_quantity IS NULL OR counted_quantity >= 0",
            name="ck_stock_document_line_counted_quantity_non_negative",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_stock_document_line"),
        sa.UniqueConstraint(
            "stock_document_id", "line_number", name="uq_stock_document_line_document_number"
        ),
        sa.ForeignKeyConstraint(
            ["stock_document_id"],
            ["stock_document.id"],
            name="fk_stock_document_line_stock_document_id_stock_document",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_stock_document_line_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["source_location_id"],
            ["location.id"],
            name="fk_stock_document_line_source_location_id_location",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["destination_location_id"],
            ["location.id"],
            name="fk_stock_document_line_destination_location_id_location",
            ondelete="RESTRICT",
        ),
    )
    op.create_index(
        "ix_stock_document_line_stock_document_id", "stock_document_line", ["stock_document_id"]
    )
    op.create_index("ix_stock_document_line_product_id", "stock_document_line", ["product_id"])
    op.create_index(
        "ix_stock_document_line_source_location_id",
        "stock_document_line",
        ["source_location_id"],
    )
    op.create_index(
        "ix_stock_document_line_destination_location_id",
        "stock_document_line",
        ["destination_location_id"],
    )

    op.create_table(
        "stock_log",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("location_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("lot_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("quantity_delta", sa.Numeric(18, 4), nullable=False),
        sa.Column("movement_type", sa.String(length=10), nullable=False),
        sa.Column("stock_document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("stock_document_line_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("unit_cost", sa.Numeric(18, 4), nullable=True),
        sa.Column("source_type", sa.String(length=30), nullable=True),
        sa.Column("source_id", sa.String(length=100), nullable=True),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "movement_type IN ('IN', 'OUT', 'MOVE', 'ADJUST')",
            name="ck_stock_log_movement_type_allowed",
        ),
        sa.CheckConstraint("quantity_delta != 0", name="ck_stock_log_quantity_delta_non_zero"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name="ck_stock_log_created_by_present"),
        sa.PrimaryKeyConstraint("id", name="pk_stock_log"),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_stock_log_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["location.id"],
            name="fk_stock_log_location_id_location",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["stock_document_id"],
            ["stock_document.id"],
            name="fk_stock_log_stock_document_id_stock_document",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["stock_document_line_id"],
            ["stock_document_line.id"],
            name="fk_stock_log_stock_document_line_id_stock_document_line",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_stock_log_product_id", "stock_log", ["product_id"])
    op.create_index("ix_stock_log_location_id", "stock_log", ["location_id"])
    op.create_index("ix_stock_log_stock_document_id", "stock_log", ["stock_document_id"])
    op.create_index("ix_stock_log_stock_document_line_id", "stock_log", ["stock_document_line_id"])
    op.create_index("ix_stock_log_created_at", "stock_log", ["created_at"])

    # Append-only guard mirroring migration 0004's audit_event trigger: the
    # ORM listeners reject writes through SQLAlchemy, and this trigger does
    # the same for every other connection. TRUNCATE remains available for
    # test and maintenance fixtures.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_stock_log_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            RAISE EXCEPTION 'stock_log is append-only: % is not allowed', TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER stock_log_append_only
        BEFORE UPDATE OR DELETE ON stock_log
        FOR EACH ROW EXECUTE FUNCTION prevent_stock_log_mutation()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS stock_log_append_only ON stock_log")
    op.execute("DROP FUNCTION IF EXISTS prevent_stock_log_mutation()")
    op.drop_table("stock_log")
    op.drop_table("stock_document_line")
    op.drop_table("inventory_balance")
    op.drop_table("stock_document")
