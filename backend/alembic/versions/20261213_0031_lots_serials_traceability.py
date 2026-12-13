"""Lots, serials and traceability tables (feature 08, P2I-27..34).

Revision ID: 20261213_0031
Revises: 20261209_0030
Create Date: 2026-12-13

Adds ``inventory_lot`` (unique per (product, lot_number) and per
(product, serial_number); serial rows carry ``serial_number`` with
``lot_number`` NULL, lot rows the reverse) and ``inventory_lot_balance``
(unique per (lot, location)), plus RESTRICT foreign keys from
``stock_document_line.lot_id`` and ``stock_log.lot_id`` to
``inventory_lot.id`` with indexes on both new FK columns. The two new FKs
are added NOT VALID and then validated in the same revision, so the scan
over existing stock rows does not block writes while the constraint is
created. Permission catalogue rows are NOT seeded here: the identity seed
syncs them from ``identity/policy.py`` on startup.

Downgrade drops the FKs and indexes, then the two tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261213_0031"
down_revision: str | None = "20261209_0030"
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
        "inventory_lot",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("lot_number", sa.String(length=100), nullable=True),
        sa.Column("serial_number", sa.String(length=100), nullable=True),
        sa.Column("expiry_date", sa.Date(), nullable=True),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("received_date", sa.Date(), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'SELLABLE'"), nullable=False
        ),
        *_actor_columns(),
        *_timestamp_columns(),
        *_actor_checks("inventory_lot"),
        sa.CheckConstraint(
            "status IN ('SELLABLE', 'QC_HOLD', 'EXPIRED', 'BLOCKED')",
            name="ck_inventory_lot_status_allowed",
        ),
        sa.CheckConstraint(
            "lot_number IS NOT NULL OR serial_number IS NOT NULL",
            name="ck_inventory_lot_lot_ref_present",
        ),
        sa.CheckConstraint(
            "lot_number IS NULL OR length(btrim(lot_number)) BETWEEN 1 AND 100",
            name="ck_inventory_lot_lot_number_present",
        ),
        sa.CheckConstraint(
            "serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100",
            name="ck_inventory_lot_serial_number_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_inventory_lot"),
        sa.UniqueConstraint(
            "product_id", "lot_number", name="uq_inventory_lot_product_id_lot_number"
        ),
        sa.UniqueConstraint(
            "product_id", "serial_number", name="uq_inventory_lot_product_id_serial_number"
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_inventory_lot_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name="fk_inventory_lot_supplier_id_supplier",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_inventory_lot_product_id", "inventory_lot", ["product_id"])
    op.create_index("ix_inventory_lot_supplier_id", "inventory_lot", ["supplier_id"])
    op.create_index("ix_inventory_lot_status", "inventory_lot", ["status"])
    op.create_index("ix_inventory_lot_expiry_date", "inventory_lot", ["expiry_date"])
    op.create_index("ix_inventory_lot_serial_number", "inventory_lot", ["serial_number"])

    op.create_table(
        "inventory_lot_balance",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("lot_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("location_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "qty",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        *_actor_columns(),
        *_timestamp_columns(),
        *_actor_checks("inventory_lot_balance"),
        sa.PrimaryKeyConstraint("id", name="pk_inventory_lot_balance"),
        sa.UniqueConstraint(
            "lot_id", "location_id", name="uq_inventory_lot_balance_lot_id_location_id"
        ),
        sa.ForeignKeyConstraint(
            ["lot_id"],
            ["inventory_lot.id"],
            name="fk_inventory_lot_balance_lot_id_inventory_lot",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["location.id"],
            name="fk_inventory_lot_balance_location_id_location",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_inventory_lot_balance_lot_id", "inventory_lot_balance", ["lot_id"])
    op.create_index(
        "ix_inventory_lot_balance_location_id", "inventory_lot_balance", ["location_id"]
    )

    # FKs onto existing stock tables: created NOT VALID, then validated.
    op.execute(
        "ALTER TABLE stock_document_line "
        "ADD CONSTRAINT fk_stock_document_line_lot_id_inventory_lot "
        "FOREIGN KEY (lot_id) REFERENCES inventory_lot(id) ON DELETE RESTRICT NOT VALID"
    )
    op.execute(
        "ALTER TABLE stock_document_line "
        "VALIDATE CONSTRAINT fk_stock_document_line_lot_id_inventory_lot"
    )
    op.create_index("ix_stock_document_line_lot_id", "stock_document_line", ["lot_id"])

    op.execute(
        "ALTER TABLE stock_log "
        "ADD CONSTRAINT fk_stock_log_lot_id_inventory_lot "
        "FOREIGN KEY (lot_id) REFERENCES inventory_lot(id) ON DELETE RESTRICT NOT VALID"
    )
    op.execute("ALTER TABLE stock_log VALIDATE CONSTRAINT fk_stock_log_lot_id_inventory_lot")
    op.create_index("ix_stock_log_lot_id", "stock_log", ["lot_id"])


def downgrade() -> None:
    op.drop_index("ix_stock_log_lot_id", table_name="stock_log")
    op.execute("ALTER TABLE stock_log DROP CONSTRAINT fk_stock_log_lot_id_inventory_lot")
    op.drop_index("ix_stock_document_line_lot_id", table_name="stock_document_line")
    op.execute(
        "ALTER TABLE stock_document_line "
        "DROP CONSTRAINT fk_stock_document_line_lot_id_inventory_lot"
    )
    op.drop_table("inventory_lot_balance")
    op.drop_table("inventory_lot")
