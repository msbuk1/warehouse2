"""Stock counts (feature 20, chunk A worktree-local revision).

Revision ID: 20261215_0040
Revises: 20261215_0039
Create Date: 2026-12-15

Adds ``stock_count`` (one warehouse/session, resolved JSONB scope,
snapshot/submitted stamps, approval and stock-document links, frozen
submit variance, cancel stamps) and ``stock_count_line`` (snapshot qty
with no non-negative check so negative balances count, counted qty,
counter stamps, frozen submit/posting fields, allocated-at-submit),
the partial unique indexes for one active count per warehouse and one
line per session/product/location(/lot), and the composite
``stock_log(product_id, location_id, lot_id, created_at)`` index the
expected-at-submit/posting recomputation reads through. Seeds system
account 5190 Stock Adjustment Expense plus the GENERIC
``STOCK_ADJUSTMENT_EXPENSE`` determination rule to it (0038 pattern), so
a count posting resolves Inventory/Stock Adjustment Expense through
feature 06A with no hard-coded nominal in code. Permission rows are NOT
seeded here: the identity seed syncs them from ``identity/policy.py``
(worktree catalogue 2026-12-13.10; coordinator renumbers this revision
and the catalogue at merge).

Downgrade drops the composite log index and both tables, then removes
the seeded rule and account in FK-safe order.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261215_0040"
down_revision: str | None = "20261215_0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STATUSES = "'DRAFT', 'COUNTING', 'SUBMITTED', 'APPROVED', 'POSTED', 'CANCELLED'"
_ACTIVE = "status IN ('COUNTING', 'SUBMITTED', 'APPROVED')"


def upgrade() -> None:
    op.create_table(
        "stock_count",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("document_number", sa.String(length=30), nullable=False),
        sa.Column("warehouse_id", sa.UUID(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'DRAFT'"),
            nullable=False,
        ),
        sa.Column(
            "scope_location_ids",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("scope_product_ids", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("snapshot_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approval_id", sa.UUID(), nullable=True),
        sa.Column("stock_document_id", sa.UUID(), nullable=True),
        sa.Column("variance_value_at_submit", sa.Numeric(18, 4), nullable=True),
        sa.Column("cancelled_by", sa.String(length=100), nullable=True),
        sa.Column("cancelled_by_user_id", sa.UUID(), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancellation_reason", sa.String(length=500), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column("created_by_user_id", sa.UUID(), nullable=True),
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
        sa.CheckConstraint(f"status IN ({_STATUSES})", name=op.f("ck_stock_count_status_allowed")),
        sa.CheckConstraint("version >= 1", name=op.f("ck_stock_count_version_positive")),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name=op.f("ck_stock_count_created_by_present")
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_stock_count_updated_by_present")
        ),
        sa.CheckConstraint(
            "variance_value_at_submit IS NULL OR variance_value_at_submit >= 0",
            name=op.f("ck_stock_count_variance_value_at_submit_non_negative"),
        ),
        sa.CheckConstraint(
            "cancelled_by IS NULL OR length(btrim(cancelled_by)) > 0",
            name=op.f("ck_stock_count_cancelled_by_present"),
        ),
        sa.CheckConstraint(
            "cancellation_reason IS NULL OR length(btrim(cancellation_reason)) BETWEEN 1 AND 500",
            name=op.f("ck_stock_count_cancellation_reason_present"),
        ),
        sa.ForeignKeyConstraint(
            ["approval_id"],
            ["approval.id"],
            name=op.f("fk_stock_count_approval_id_approval"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["cancelled_by_user_id"],
            ["app_user.id"],
            name=op.f("fk_stock_count_cancelled_by_user_id_app_user"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_user_id"],
            ["app_user.id"],
            name=op.f("fk_stock_count_created_by_user_id_app_user"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["stock_document_id"],
            ["stock_document.id"],
            name=op.f("fk_stock_count_stock_document_id_stock_document"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["warehouse_id"],
            ["warehouse.id"],
            name=op.f("fk_stock_count_warehouse_id_warehouse"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stock_count")),
        sa.UniqueConstraint("document_number", name="uq_stock_count_document_number"),
    )
    op.create_index(
        "uq_stock_count_one_active_warehouse",
        "stock_count",
        ["warehouse_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE),
    )
    op.create_index(
        "ix_stock_count_warehouse_id_status",
        "stock_count",
        ["warehouse_id", "status"],
        unique=False,
    )
    op.create_index("ix_stock_count_approval_id", "stock_count", ["approval_id"], unique=False)
    op.create_index(
        "ix_stock_count_stock_document_id", "stock_count", ["stock_document_id"], unique=False
    )
    op.create_index(
        "ix_stock_count_created_by_user_id", "stock_count", ["created_by_user_id"], unique=False
    )
    op.create_index(
        "ix_stock_count_cancelled_by_user_id", "stock_count", ["cancelled_by_user_id"], unique=False
    )
    op.create_table(
        "stock_count_line",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("stock_count_id", sa.UUID(), nullable=False),
        sa.Column("product_id", sa.UUID(), nullable=False),
        sa.Column("location_id", sa.UUID(), nullable=False),
        sa.Column("lot_id", sa.UUID(), nullable=True),
        sa.Column("snapshot_qty", sa.Numeric(18, 4), nullable=False),
        sa.Column("counted_quantity", sa.Numeric(18, 4), nullable=True),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("counted_by", sa.String(length=100), nullable=True),
        sa.Column("counted_by_user_id", sa.UUID(), nullable=True),
        sa.Column("counted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expected_at_submit", sa.Numeric(18, 4), nullable=True),
        sa.Column("variance_at_submit", sa.Numeric(18, 4), nullable=True),
        sa.Column("variance_value_at_submit", sa.Numeric(18, 4), nullable=True),
        sa.Column("expected_at_posting", sa.Numeric(18, 4), nullable=True),
        sa.Column("variance_at_posting", sa.Numeric(18, 4), nullable=True),
        sa.Column("allocated_at_submit", sa.Numeric(18, 4), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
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
        sa.CheckConstraint(
            "counted_quantity IS NULL OR counted_quantity >= 0",
            name=op.f("ck_stock_count_line_counted_quantity_non_negative"),
        ),
        sa.CheckConstraint(
            "variance_value_at_submit IS NULL OR variance_value_at_submit >= 0",
            name=op.f("ck_stock_count_line_variance_value_at_submit_non_negative"),
        ),
        sa.CheckConstraint(
            "allocated_at_submit IS NULL OR allocated_at_submit >= 0",
            name=op.f("ck_stock_count_line_allocated_at_submit_non_negative"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_stock_count_line_version_positive")),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_stock_count_line_created_by_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_stock_count_line_updated_by_present"),
        ),
        sa.CheckConstraint(
            "counted_by IS NULL OR length(btrim(counted_by)) > 0",
            name=op.f("ck_stock_count_line_counted_by_present"),
        ),
        sa.CheckConstraint(
            "note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500",
            name=op.f("ck_stock_count_line_note_present"),
        ),
        sa.ForeignKeyConstraint(
            ["counted_by_user_id"],
            ["app_user.id"],
            name=op.f("fk_stock_count_line_counted_by_user_id_app_user"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["location.id"],
            name=op.f("fk_stock_count_line_location_id_location"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["lot_id"],
            ["inventory_lot.id"],
            name=op.f("fk_stock_count_line_lot_id_inventory_lot"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name=op.f("fk_stock_count_line_product_id_product"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["stock_count_id"],
            ["stock_count.id"],
            name=op.f("fk_stock_count_line_stock_count_id_stock_count"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stock_count_line")),
    )
    op.create_index(
        "uq_stock_count_line_session_product_location_no_lot",
        "stock_count_line",
        ["stock_count_id", "product_id", "location_id"],
        unique=True,
        postgresql_where=sa.text("lot_id IS NULL"),
    )
    op.create_index(
        "uq_stock_count_line_session_product_location_lot",
        "stock_count_line",
        ["stock_count_id", "product_id", "location_id", "lot_id"],
        unique=True,
        postgresql_where=sa.text("lot_id IS NOT NULL"),
    )
    op.create_index(
        "ix_stock_count_line_stock_count_id_location_id",
        "stock_count_line",
        ["stock_count_id", "location_id"],
        unique=False,
    )
    op.create_index(
        "ix_stock_count_line_stock_count_id_product_id",
        "stock_count_line",
        ["stock_count_id", "product_id"],
        unique=False,
    )
    op.create_index("ix_stock_count_line_lot_id", "stock_count_line", ["lot_id"], unique=False)
    op.create_index(
        "ix_stock_log_product_location_lot_created_at",
        "stock_log",
        ["product_id", "location_id", "lot_id", "created_at"],
        unique=False,
    )
    # Seeded Stock Adjustment Expense account + GENERIC determination rule
    # (0038 pattern): postings resolve role STOCK_ADJUSTMENT_EXPENSE
    # company-wide through feature 06A, never a hard-coded nominal.
    op.execute(
        "INSERT INTO account (id, code, name, account_type, is_control, is_system) "
        "SELECT gen_random_uuid(), '5190', 'Stock Adjustment Expense', 'EXPENSE', false, true "
        "WHERE NOT EXISTS (SELECT 1 FROM account WHERE code = '5190')"
    )
    op.execute(
        "INSERT INTO account_determination_rule "
        "(id, transaction_type, role, account_id, priority, is_active, created_by, updated_by) "
        "SELECT gen_random_uuid(), 'GENERIC', 'STOCK_ADJUSTMENT_EXPENSE', a.id, 0, true, "
        "'system', 'system' "
        "FROM account a WHERE a.code = '5190' "
        "AND NOT EXISTS (SELECT 1 FROM account_determination_rule r "
        "WHERE r.transaction_type = 'GENERIC' AND r.role = 'STOCK_ADJUSTMENT_EXPENSE')"
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM account_determination_rule "
        "WHERE transaction_type = 'GENERIC' AND role = 'STOCK_ADJUSTMENT_EXPENSE'"
    )
    op.execute("DELETE FROM account WHERE code = '5190' AND is_system")
    op.drop_index("ix_stock_log_product_location_lot_created_at", table_name="stock_log")
    op.drop_table("stock_count_line")
    op.drop_table("stock_count")
