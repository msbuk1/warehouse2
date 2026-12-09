"""Journal templates and recurring journals (feature 06B, R2R-55..58).

Revision ID: 20261209_0020
Revises: 20261209_0019
Create Date: 2026-12-09

Adds ``journal_template``/``journal_template_line`` (reusable line sets with
no accounting effect), ``recurring_journal``/``recurring_journal_line``
(schedules carrying snapshot lines; ``template_id`` is SET NULL provenance),
``recurring_journal_run``/``recurring_journal_run_line`` (due suggestions
with their own snapshot lines, unique per schedule and due date) and
``scheduled_reversal`` (one automatic reversal per original journal).
Line tables mirror ``journal_line``: NUMERIC(18,4) via the models, exactly
one side positive, plus a nullable JSONB dimension map reserved for 06D.

The downgrade drops all seven tables.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0020"
down_revision: str | None = "20261209_0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FREQUENCIES_SQL = "'MONTHLY', 'QUARTERLY', 'ANNUAL'"
_RUN_STATUSES_SQL = "'SUGGESTED', 'POSTED', 'SKIPPED'"
_REVERSAL_STATUSES_SQL = "'SCHEDULED', 'POSTED', 'EXCEPTION', 'CANCELLED'"


def _audit_columns() -> list[sa.Column]:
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


def _line_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("line_number >= 1", name=f"ck_{table}_line_number_positive"),
        sa.CheckConstraint("debit >= 0", name=f"ck_{table}_debit_non_negative"),
        sa.CheckConstraint("credit >= 0", name=f"ck_{table}_credit_non_negative"),
        sa.CheckConstraint(
            "(debit > 0 AND credit = 0) OR (debit = 0 AND credit > 0)",
            name=f"ck_{table}_exactly_one_side_positive",
        ),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 255",
            name=f"ck_{table}_description_present",
        ),
    ]


def _line_columns() -> list[sa.Column]:
    return [
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "debit", sa.Numeric(precision=18, scale=4), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "credit", sa.Numeric(precision=18, scale=4), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("description", sa.String(length=255), nullable=True),
        sa.Column("dimensions", postgresql.JSONB(), nullable=True),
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
        "journal_template",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        *_audit_columns(),
        sa.CheckConstraint("version >= 1", name="ck_journal_template_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_journal_template_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_journal_template_updated_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_journal_template_name_present"
        ),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="ck_journal_template_description_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_journal_template"),
    )
    op.create_index("ix_journal_template_is_active", "journal_template", ["is_active"])

    op.create_table(
        "journal_template_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("template_id", postgresql.UUID(as_uuid=True), nullable=False),
        *_line_columns(),
        *_line_checks("journal_template_line"),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["journal_template.id"],
            name="fk_journal_template_line_template_id_journal_template",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name="fk_journal_template_line_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_journal_template_line"),
        sa.UniqueConstraint("template_id", "line_number", name="uq_journal_template_line_number"),
    )
    op.create_index(
        "ix_journal_template_line_template_id", "journal_template_line", ["template_id"]
    )
    op.create_index("ix_journal_template_line_account_id", "journal_template_line", ["account_id"])

    op.create_table(
        "recurring_journal",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("template_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("frequency", sa.String(length=20), nullable=False),
        sa.Column("posting_day", sa.Integer(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=True),
        sa.Column("next_run_date", sa.Date(), nullable=True),
        sa.Column("reversal_day", sa.Integer(), server_default=sa.text("1"), nullable=False),
        *_audit_columns(),
        sa.CheckConstraint("version >= 1", name="ck_recurring_journal_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_recurring_journal_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_recurring_journal_updated_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name="ck_recurring_journal_name_present"
        ),
        sa.CheckConstraint(
            f"frequency IN ({_FREQUENCIES_SQL})", name="ck_recurring_journal_frequency_allowed"
        ),
        sa.CheckConstraint(
            "posting_day BETWEEN 1 AND 31", name="ck_recurring_journal_posting_day_range"
        ),
        sa.CheckConstraint(
            "reversal_day BETWEEN 1 AND 31", name="ck_recurring_journal_reversal_day_range"
        ),
        sa.CheckConstraint(
            "end_date IS NULL OR end_date >= start_date",
            name="ck_recurring_journal_date_range_consistent",
        ),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["journal_template.id"],
            name="fk_recurring_journal_template_id_journal_template",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_recurring_journal"),
    )
    op.create_index("ix_recurring_journal_template_id", "recurring_journal", ["template_id"])
    op.create_index("ix_recurring_journal_next_run_date", "recurring_journal", ["next_run_date"])
    op.create_index("ix_recurring_journal_is_active", "recurring_journal", ["is_active"])

    op.create_table(
        "recurring_journal_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("recurring_journal_id", postgresql.UUID(as_uuid=True), nullable=False),
        *_line_columns(),
        *_line_checks("recurring_journal_line"),
        sa.ForeignKeyConstraint(
            ["recurring_journal_id"],
            ["recurring_journal.id"],
            name="fk_rjl_recurring_journal_id_rj",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name="fk_recurring_journal_line_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_recurring_journal_line"),
        sa.UniqueConstraint(
            "recurring_journal_id", "line_number", name="uq_recurring_journal_line_number"
        ),
    )
    op.create_index(
        "ix_recurring_journal_line_recurring_journal_id",
        "recurring_journal_line",
        ["recurring_journal_id"],
    )
    op.create_index(
        "ix_recurring_journal_line_account_id", "recurring_journal_line", ["account_id"]
    )

    op.create_table(
        "recurring_journal_run",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("recurring_journal_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'SUGGESTED'"), nullable=False
        ),
        sa.Column("journal_entry_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("skip_reason", sa.String(length=255), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column("posted_by", sa.String(length=100), nullable=True),
        sa.Column("posted_at", sa.DateTime(timezone=True), nullable=True),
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
            f"status IN ({_RUN_STATUSES_SQL})", name="ck_recurring_journal_run_status_allowed"
        ),
        sa.CheckConstraint("version >= 1", name="ck_recurring_journal_run_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_recurring_journal_run_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_recurring_journal_run_updated_by_present"
        ),
        sa.CheckConstraint(
            "skip_reason IS NULL OR length(btrim(skip_reason)) BETWEEN 1 AND 255",
            name="ck_recurring_journal_run_skip_reason_present",
        ),
        sa.ForeignKeyConstraint(
            ["recurring_journal_id"],
            ["recurring_journal.id"],
            name="fk_rj_run_recurring_journal_id_rj",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["journal_entry_id"],
            ["journal_entry.id"],
            name="fk_recurring_journal_run_journal_entry_id_journal_entry",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_recurring_journal_run"),
        sa.UniqueConstraint(
            "recurring_journal_id", "due_date", name="uq_recurring_journal_run_due_date"
        ),
        sa.UniqueConstraint("journal_entry_id", name="uq_recurring_journal_run_journal_entry_id"),
    )
    op.create_index(
        "ix_recurring_journal_run_recurring_journal_id",
        "recurring_journal_run",
        ["recurring_journal_id"],
    )
    op.create_index("ix_recurring_journal_run_status", "recurring_journal_run", ["status"])
    op.create_index("ix_recurring_journal_run_due_date", "recurring_journal_run", ["due_date"])
    op.create_index(
        "ix_recurring_journal_run_journal_entry_id",
        "recurring_journal_run",
        ["journal_entry_id"],
    )

    op.create_table(
        "recurring_journal_run_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("run_id", postgresql.UUID(as_uuid=True), nullable=False),
        *_line_columns(),
        *_line_checks("recurring_journal_run_line"),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["recurring_journal_run.id"],
            name="fk_recurring_journal_run_line_run_id_recurring_journal_run",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["account.id"],
            name="fk_recurring_journal_run_line_account_id_account",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_recurring_journal_run_line"),
        sa.UniqueConstraint("run_id", "line_number", name="uq_recurring_journal_run_line_number"),
    )
    op.create_index(
        "ix_recurring_journal_run_line_run_id", "recurring_journal_run_line", ["run_id"]
    )
    op.create_index(
        "ix_recurring_journal_run_line_account_id", "recurring_journal_run_line", ["account_id"]
    )

    op.create_table(
        "scheduled_reversal",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("original_journal_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("run_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("due_date", sa.Date(), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'SCHEDULED'"), nullable=False
        ),
        sa.Column("posted_journal_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("exception_reason", sa.String(length=255), nullable=True),
        sa.Column("cancelled_reason", sa.String(length=255), nullable=True),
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
            f"status IN ({_REVERSAL_STATUSES_SQL})", name="ck_scheduled_reversal_status_allowed"
        ),
        sa.CheckConstraint("version >= 1", name="ck_scheduled_reversal_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_scheduled_reversal_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_scheduled_reversal_updated_by_present"
        ),
        sa.CheckConstraint(
            "exception_reason IS NULL OR length(btrim(exception_reason)) BETWEEN 1 AND 255",
            name="ck_scheduled_reversal_exception_reason_present",
        ),
        sa.CheckConstraint(
            "cancelled_reason IS NULL OR length(btrim(cancelled_reason)) BETWEEN 1 AND 255",
            name="ck_scheduled_reversal_cancelled_reason_present",
        ),
        sa.ForeignKeyConstraint(
            ["original_journal_id"],
            ["journal_entry.id"],
            name="fk_scheduled_reversal_original_journal_id_journal_entry",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["recurring_journal_run.id"],
            name="fk_scheduled_reversal_run_id_recurring_journal_run",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["posted_journal_id"],
            ["journal_entry.id"],
            name="fk_scheduled_reversal_posted_journal_id_journal_entry",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_scheduled_reversal"),
        sa.UniqueConstraint(
            "original_journal_id", name="uq_scheduled_reversal_original_journal_id"
        ),
        sa.UniqueConstraint("posted_journal_id", name="uq_scheduled_reversal_posted_journal_id"),
    )
    op.create_index(
        "ix_scheduled_reversal_original_journal_id", "scheduled_reversal", ["original_journal_id"]
    )
    op.create_index("ix_scheduled_reversal_run_id", "scheduled_reversal", ["run_id"])
    op.create_index("ix_scheduled_reversal_status", "scheduled_reversal", ["status"])
    op.create_index("ix_scheduled_reversal_due_date", "scheduled_reversal", ["due_date"])
    op.create_index(
        "ix_scheduled_reversal_posted_journal_id", "scheduled_reversal", ["posted_journal_id"]
    )


def downgrade() -> None:
    op.drop_table("scheduled_reversal")
    op.drop_table("recurring_journal_run_line")
    op.drop_table("recurring_journal_run")
    op.drop_table("recurring_journal_line")
    op.drop_table("recurring_journal")
    op.drop_table("journal_template_line")
    op.drop_table("journal_template")
