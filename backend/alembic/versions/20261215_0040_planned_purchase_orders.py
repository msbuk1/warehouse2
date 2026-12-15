"""Planned purchase orders (feature 19, chunk A: foundation).

Revision ID: 20261215_0040
Revises: 20261215_0039
Create Date: 2026-12-15

Adds the separate planned-PO aggregate (``planned_purchase_order`` header
with hand-copied document columns and a string status, plus
``planned_purchase_order_line``), the nullable back-link
``reorder_suggestion.planned_po_id`` and the unique nullable back-link
``purchase_order.planned_po_id`` (stamped by chunk B release; the circular
FK pair is fine because both columns are nullable and this revision creates
the planned tables before the two back-links). Line-to-header FK is
RESTRICT: lines never outlive their header, and headers are never deleted.
``requested_date`` on the header is a nullable earliest-need hint; each
line's ``required_date`` is authoritative. ``synced_approval_id`` records
the last approval decision already reflected on the header so approval
sync stays idempotent.
Permission catalogue rows are NOT seeded here: the identity seed syncs
them from ``identity/policy.py`` (catalogue 2026-12-13.10).

Downgrade drops the back-link columns, then the line and header tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261215_0040"
down_revision: str | None = "20261215_0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "planned_purchase_order",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "document_type",
            sa.String(length=40),
            server_default=sa.text("'PLANNED_PURCHASE_ORDER'"),
            nullable=False,
        ),
        sa.Column("document_number", sa.String(length=40), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'DRAFT'"), nullable=False
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "currency_code",
            sa.String(length=3),
            server_default=sa.text("'GBP'"),
            nullable=False,
        ),
        sa.Column("supplier_id", sa.UUID(), nullable=False),
        sa.Column("warehouse_id", sa.UUID(), nullable=False),
        sa.Column("notes", sa.String(length=500), nullable=True),
        sa.Column("requested_date", sa.Date(), nullable=True),
        sa.Column("approval_id", sa.UUID(), nullable=True),
        sa.Column("synced_approval_id", sa.UUID(), nullable=True),
        sa.Column("released_po_id", sa.UUID(), nullable=True),
        sa.Column("created_by_user_id", sa.UUID(), nullable=True),
        sa.Column("cancel_reason", sa.String(length=500), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_by", sa.String(length=100), nullable=True),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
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
            "(cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL "
            "AND length(btrim(cancel_reason)) BETWEEN 1 AND 500)",
            name="ck_planned_purchase_order_cancel_consistent",
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name="ck_planned_purchase_order_created_by_present",
        ),
        sa.CheckConstraint(
            "currency_code ~ '^[A-Z]{3}$'",
            name="ck_planned_purchase_order_currency_code_format",
        ),
        sa.CheckConstraint(
            "document_type = 'PLANNED_PURCHASE_ORDER'",
            name="ck_planned_purchase_order_document_type_planned_po",
        ),
        sa.CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500",
            name="ck_planned_purchase_order_notes_present",
        ),
        sa.CheckConstraint(
            "(status = 'ORDERED') = (released_po_id IS NOT NULL)",
            name="ck_planned_purchase_order_ordered_consistent",
        ),
        sa.CheckConstraint(
            "status IN ('DRAFT', 'APPROVED', 'ORDERED', 'CANCELLED')",
            name="ck_planned_purchase_order_status_allowed",
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name="ck_planned_purchase_order_updated_by_present",
        ),
        sa.CheckConstraint("version >= 1", name="ck_planned_purchase_order_version_positive"),
        sa.ForeignKeyConstraint(
            ["approval_id"],
            ["approval.id"],
            name="fk_planned_purchase_order_approval_id_approval",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_user_id"],
            ["app_user.id"],
            name="fk_planned_purchase_order_created_by_user_id_app_user",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["released_po_id"],
            ["purchase_order.id"],
            name="fk_planned_purchase_order_released_po_id_purchase_order",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name="fk_planned_purchase_order_supplier_id_supplier",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["synced_approval_id"],
            ["approval.id"],
            name="fk_planned_purchase_order_synced_approval_id_approval",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name="fk_planned_purchase_order_warehouse_id_warehouse",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_planned_purchase_order"),
        sa.UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_planned_purchase_order_document_type_document_number",
        ),
        sa.UniqueConstraint("released_po_id", name="uq_planned_purchase_order_released_po_id"),
    )
    op.create_index(
        "ix_planned_purchase_order_approval_id",
        "planned_purchase_order",
        ["approval_id"],
        unique=False,
    )
    op.create_index(
        "ix_planned_purchase_order_created_by_user_id",
        "planned_purchase_order",
        ["created_by_user_id"],
        unique=False,
    )
    op.create_index(
        "ix_planned_purchase_order_supplier_warehouse_status",
        "planned_purchase_order",
        ["supplier_id", "warehouse_id", "status"],
        unique=False,
    )
    op.create_table(
        "planned_purchase_order_line",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("planned_purchase_order_id", sa.UUID(), nullable=False),
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("product_id", sa.UUID(), nullable=False),
        sa.Column("quantity", sa.Numeric(18, 4), nullable=False),
        sa.Column("required_date", sa.Date(), nullable=True),
        sa.Column("estimated_unit_cost", sa.Numeric(18, 4), nullable=True),
        sa.Column("notes", sa.String(length=500), nullable=True),
        sa.Column("source_suggestion_id", sa.UUID(), nullable=True),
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
            "estimated_unit_cost IS NULL OR estimated_unit_cost >= 0",
            name="ck_planned_purchase_order_line_estimated_non_negative",
        ),
        sa.CheckConstraint(
            "line_number > 0", name="ck_planned_purchase_order_line_line_number_positive"
        ),
        sa.CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500",
            name="ck_planned_purchase_order_line_notes_present",
        ),
        sa.CheckConstraint("quantity > 0", name="ck_planned_purchase_order_line_quantity_positive"),
        sa.ForeignKeyConstraint(
            ["planned_purchase_order_id"],
            ["planned_purchase_order.id"],
            name="fk_planned_po_line_planned_po",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_planned_purchase_order_line_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["source_suggestion_id"],
            ["reorder_suggestion.id"],
            name="fk_ppo_line_source_suggestion",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_planned_purchase_order_line"),
        sa.UniqueConstraint(
            "planned_purchase_order_id",
            "line_number",
            name="uq_planned_purchase_order_line_ppo_line_number",
        ),
    )
    op.create_index(
        "ix_planned_purchase_order_line_ppo_product",
        "planned_purchase_order_line",
        ["planned_purchase_order_id", "product_id"],
        unique=False,
    )
    op.create_index(
        "ix_planned_purchase_order_line_source_suggestion_id",
        "planned_purchase_order_line",
        ["source_suggestion_id"],
        unique=False,
    )
    op.add_column("reorder_suggestion", sa.Column("planned_po_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "fk_reorder_suggestion_planned_po_id_planned_purchase_order",
        "reorder_suggestion",
        "planned_purchase_order",
        ["planned_po_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_reorder_suggestion_planned_po_id",
        "reorder_suggestion",
        ["planned_po_id"],
        unique=False,
    )
    op.add_column("purchase_order", sa.Column("planned_po_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "fk_purchase_order_planned_po_id_planned_purchase_order",
        "purchase_order",
        "planned_purchase_order",
        ["planned_po_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_unique_constraint(
        "uq_purchase_order_planned_po_id", "purchase_order", ["planned_po_id"]
    )
    op.create_index(
        "ix_purchase_order_planned_po_id",
        "purchase_order",
        ["planned_po_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_purchase_order_planned_po_id", table_name="purchase_order")
    op.drop_constraint("uq_purchase_order_planned_po_id", "purchase_order", type_="unique")
    op.drop_constraint(
        "fk_purchase_order_planned_po_id_planned_purchase_order",
        "purchase_order",
        type_="foreignkey",
    )
    op.drop_column("purchase_order", "planned_po_id")
    op.drop_index("ix_reorder_suggestion_planned_po_id", table_name="reorder_suggestion")
    op.drop_constraint(
        "fk_reorder_suggestion_planned_po_id_planned_purchase_order",
        "reorder_suggestion",
        type_="foreignkey",
    )
    op.drop_column("reorder_suggestion", "planned_po_id")
    op.drop_index(
        "ix_planned_purchase_order_line_source_suggestion_id",
        table_name="planned_purchase_order_line",
    )
    op.drop_index(
        "ix_planned_purchase_order_line_ppo_product",
        table_name="planned_purchase_order_line",
    )
    op.drop_table("planned_purchase_order_line")
    op.drop_index(
        "ix_planned_purchase_order_supplier_warehouse_status",
        table_name="planned_purchase_order",
    )
    op.drop_index(
        "ix_planned_purchase_order_created_by_user_id",
        table_name="planned_purchase_order",
    )
    op.drop_index("ix_planned_purchase_order_approval_id", table_name="planned_purchase_order")
    op.drop_table("planned_purchase_order")
