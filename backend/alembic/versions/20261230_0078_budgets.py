"""Add budgets and budget lines.

Revision ID: 20261230_0078
Revises: 20261230_0077
Create Date: 2026-12-30

``budget`` holds the versions of a fiscal year's budget; the partial unique
index allows one ``ACTIVE`` version for each year. ``budget_line`` holds one
amount for each account, period and dimension combination, stored
debit-positive. Nothing in the ledger refers to either table.

Downgrade drops both tables, including any budgets entered.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261230_0078"
down_revision: str | None = "20261230_0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def _actor(name: str) -> sa.Column[object]:
    return sa.Column(
        name, sa.String(length=100), server_default=sa.text("'system'"), nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "budget",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("fiscal_year_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'DRAFT'"), nullable=False
        ),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("copied_from_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("activated_by", sa.String(length=100), nullable=True),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        _actor("created_by"),
        _actor("updated_by"),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')", name=op.f("ck_budget_status_allowed")
        ),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name=op.f("ck_budget_name_present")
        ),
        sa.CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 1000",
            name=op.f("ck_budget_notes_present"),
        ),
        sa.CheckConstraint("version_number >= 1", name=op.f("ck_budget_version_number_positive")),
        sa.CheckConstraint("version >= 1", name=op.f("ck_budget_version_positive")),
        sa.CheckConstraint(
            "copied_from_id IS NULL OR copied_from_id <> id",
            name=op.f("ck_budget_copied_from_not_self"),
        ),
        sa.CheckConstraint(
            "(activated_at IS NULL) = (activated_by IS NULL)",
            name=op.f("ck_budget_activation_stamp_paired"),
        ),
        sa.CheckConstraint(
            "status <> 'ACTIVE' OR activated_at IS NOT NULL",
            name=op.f("ck_budget_active_has_activation_stamp"),
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name=op.f("ck_budget_created_by_present")
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_budget_updated_by_present")
        ),
        sa.ForeignKeyConstraint(
            ["fiscal_year_id"],
            ["fiscal_year.id"],
            name=op.f("fk_budget_fiscal_year_id_fiscal_year"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["copied_from_id"],
            ["budget.id"],
            name=op.f("fk_budget_copied_from_id_budget"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_budget")),
        sa.UniqueConstraint("fiscal_year_id", "version_number", name="uq_budget_year_version"),
    )
    op.create_index(
        "uq_budget_one_active_per_year",
        "budget",
        ["fiscal_year_id"],
        unique=True,
        postgresql_where=sa.text("status = 'ACTIVE'"),
    )
    op.create_index("ix_budget_copied_from_id", "budget", ["copied_from_id"])

    op.create_table(
        "budget_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("budget_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("period_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "dimensions",
            postgresql.JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "amount = round(amount, 2)", name=op.f("ck_budget_line_amount_two_decimals")
        ),
        sa.CheckConstraint(
            "jsonb_typeof(dimensions) = 'array'", name=op.f("ck_budget_line_dimensions_array")
        ),
        sa.ForeignKeyConstraint(
            ["budget_id"],
            ["budget.id"],
            name=op.f("fk_budget_line_budget_id_budget"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name=op.f("fk_budget_line_account_id_account"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["period_id"],
            ["accounting_period.id"],
            name=op.f("fk_budget_line_period_id_accounting_period"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_budget_line")),
        sa.UniqueConstraint(
            "budget_id",
            "account_id",
            "period_id",
            "dimensions",
            name="uq_budget_line_account_period_dimensions",
        ),
    )
    op.create_index("ix_budget_line_account_id", "budget_line", ["account_id"])
    op.create_index("ix_budget_line_period_id", "budget_line", ["period_id"])


def downgrade() -> None:
    op.drop_table("budget_line")
    op.drop_table("budget")
