"""Customer statements and credit control schema (feature 25, chunk 1).

Revision ID: 20261215_0043
Revises: 20261215_0042
Create Date: 2026-12-15

Schema groundwork for customer statements and credit control: message
templates, reminder policies and steps (one active policy, partial unique),
statement runs (status derived from the linked job, so no status column;
``job_id`` is nullable until chunk 2 queues runs) and versioned statements,
reminders with per-invoice coverage history, invoice disputes and promises
to pay. Every FK is RESTRICT and manually indexed; reminders/statements are
immutable history.

Seed: one default template (``DEFAULT_REMINDER``), the active policy
``Standard Credit Control`` and steps at 1/7/14 days overdue (interval 7)
pointing at that template. Downgrade deletes the seeds first, then drops.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261215_0043"
down_revision: str | None = "20261215_0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | None = None


def _timestamps() -> list[sa.Column]:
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


def _master_data_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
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
    ]


def _actor_columns() -> list[sa.Column]:
    return [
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
    ]


_SHA256_CHECK = "sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'"
_BYTE_SIZE_CHECK = "byte_size IS NULL OR byte_size >= 0"
_CREATED_BY_CHECK = "length(btrim(created_by)) > 0"
_UPDATED_BY_CHECK = "length(btrim(updated_by)) > 0"


def upgrade() -> None:
    # -- message_template -------------------------------------------------------
    op.create_table(
        "message_template",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("code", sa.String(length=50), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        *_master_data_columns(),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name=op.f("ck_message_template_version_positive")),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_message_template_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_message_template_updated_by_present")),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 50",
            name=op.f("ck_message_template_code_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(subject)) BETWEEN 1 AND 200",
            name=op.f("ck_message_template_subject_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(body)) > 0", name=op.f("ck_message_template_body_present")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_message_template")),
        sa.UniqueConstraint("code", name="uq_message_template_code"),
    )

    # -- reminder_policy --------------------------------------------------------
    op.create_table(
        "reminder_policy",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        *_master_data_columns(),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name=op.f("ck_reminder_policy_version_positive")),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_reminder_policy_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_reminder_policy_updated_by_present")),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100",
            name=op.f("ck_reminder_policy_name_present"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reminder_policy")),
    )
    op.create_index(
        "uq_reminder_policy_single_active",
        "reminder_policy",
        ["is_active"],
        unique=True,
        postgresql_where=sa.text("is_active"),
    )

    # -- reminder_policy_step ---------------------------------------------------
    op.create_table(
        "reminder_policy_step",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("policy_id", sa.UUID(), nullable=False),
        sa.Column("template_id", sa.UUID(), nullable=False),
        sa.Column("days_overdue", sa.Integer(), nullable=False),
        sa.Column("interval_days", sa.Integer(), nullable=False),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        *_timestamps(),
        sa.CheckConstraint(
            "days_overdue > 0", name=op.f("ck_reminder_policy_step_days_overdue_positive")
        ),
        sa.CheckConstraint(
            "interval_days >= 1", name=op.f("ck_reminder_policy_step_interval_days_positive")
        ),
        sa.ForeignKeyConstraint(
            ["policy_id"],
            ["reminder_policy.id"],
            name=op.f("fk_reminder_policy_step_policy_id_reminder_policy"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["message_template.id"],
            name=op.f("fk_reminder_policy_step_template_id_message_template"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reminder_policy_step")),
        sa.UniqueConstraint(
            "policy_id", "days_overdue", name="uq_reminder_policy_step_policy_days"
        ),
    )
    op.create_index(
        "ix_reminder_policy_step_policy_id", "reminder_policy_step", ["policy_id"], unique=False
    )
    op.create_index(
        "ix_reminder_policy_step_template_id",
        "reminder_policy_step",
        ["template_id"],
        unique=False,
    )

    # -- statement_run ------------------------------------------------------------
    op.create_table(
        "statement_run",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("job_id", sa.UUID(), nullable=True),
        sa.Column("period_from", sa.Date(), nullable=False),
        sa.Column("period_to", sa.Date(), nullable=False),
        sa.Column("selection_kind", sa.String(length=20), nullable=False),
        sa.Column("customer_group_id", sa.UUID(), nullable=True),
        sa.Column("customer_ids", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        *_actor_columns(),
        *_timestamps(),
        sa.CheckConstraint(
            "selection_kind IN ('ALL', 'GROUP', 'LIST')",
            name=op.f("ck_statement_run_selection_kind_allowed"),
        ),
        sa.CheckConstraint(
            "period_from <= period_to", name=op.f("ck_statement_run_period_range_consistent")
        ),
        sa.CheckConstraint(
            "customer_ids IS NULL OR jsonb_typeof(customer_ids) = 'array'",
            name=op.f("ck_statement_run_customer_ids_array"),
        ),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_statement_run_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_statement_run_updated_by_present")),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["job.id"],
            name=op.f("fk_statement_run_job_id_job"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["customer_group_id"],
            ["customer_group.id"],
            name=op.f("fk_statement_run_customer_group_id_customer_group"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_statement_run")),
        sa.UniqueConstraint("job_id", name="uq_statement_run_job_id"),
    )
    op.create_index("ix_statement_run_job_id", "statement_run", ["job_id"], unique=False)
    op.create_index(
        "ix_statement_run_customer_group_id",
        "statement_run",
        ["customer_group_id"],
        unique=False,
    )
    op.create_index("ix_statement_run_period_from", "statement_run", ["period_from"], unique=False)

    # -- statement ------------------------------------------------------------------
    op.create_table(
        "statement",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("statement_run_id", sa.UUID(), nullable=False),
        sa.Column("customer_id", sa.UUID(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("period_from", sa.Date(), nullable=False),
        sa.Column("period_to", sa.Date(), nullable=False),
        sa.Column(
            "opening_balance",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "closing_balance",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "ageing_snapshot",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("customer_name", sa.String(length=200), nullable=True),
        sa.Column("customer_address_line1", sa.String(length=200), nullable=True),
        sa.Column("customer_address_line2", sa.String(length=200), nullable=True),
        sa.Column("customer_city", sa.String(length=100), nullable=True),
        sa.Column("customer_county", sa.String(length=100), nullable=True),
        sa.Column("customer_postcode", sa.String(length=20), nullable=True),
        sa.Column("customer_country_code", sa.String(length=2), nullable=True),
        sa.Column("sha256", sa.String(length=64), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=True),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'PENDING'"),
            nullable=False,
        ),
        sa.Column("error_text", sa.Text(), nullable=True),
        sa.Column("rendered_at", sa.DateTime(timezone=True), nullable=True),
        *_actor_columns(),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('PENDING', 'RENDERED', 'FAILED')",
            name=op.f("ck_statement_status_allowed"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_statement_version_positive")),
        sa.CheckConstraint(
            "period_from <= period_to", name=op.f("ck_statement_period_range_consistent")
        ),
        sa.CheckConstraint(
            "jsonb_typeof(ageing_snapshot) = 'object'", name=op.f("ck_statement_ageing_object")
        ),
        sa.CheckConstraint(
            "customer_name IS NULL OR length(btrim(customer_name)) BETWEEN 1 AND 200",
            name=op.f("ck_statement_customer_name_present"),
        ),
        sa.CheckConstraint(
            "customer_address_line1 IS NULL "
            "OR length(btrim(customer_address_line1)) BETWEEN 1 AND 200",
            name=op.f("ck_statement_customer_address_line1_present"),
        ),
        sa.CheckConstraint(
            "customer_address_line2 IS NULL "
            "OR length(btrim(customer_address_line2)) BETWEEN 1 AND 200",
            name=op.f("ck_statement_customer_address_line2_present"),
        ),
        sa.CheckConstraint(
            "customer_city IS NULL OR length(btrim(customer_city)) BETWEEN 1 AND 100",
            name=op.f("ck_statement_customer_city_present"),
        ),
        sa.CheckConstraint(
            "customer_county IS NULL OR length(btrim(customer_county)) BETWEEN 1 AND 100",
            name=op.f("ck_statement_customer_county_present"),
        ),
        sa.CheckConstraint(
            "customer_postcode IS NULL OR length(btrim(customer_postcode)) BETWEEN 1 AND 20",
            name=op.f("ck_statement_customer_postcode_present"),
        ),
        sa.CheckConstraint(
            "customer_country_code IS NULL OR (length(customer_country_code) = 2 "
            "AND customer_country_code = upper(customer_country_code))",
            name=op.f("ck_statement_customer_country_code_format"),
        ),
        sa.CheckConstraint(_SHA256_CHECK, name=op.f("ck_statement_sha256_format")),
        sa.CheckConstraint(_BYTE_SIZE_CHECK, name=op.f("ck_statement_byte_size_non_negative")),
        sa.CheckConstraint(
            "error_text IS NULL OR length(btrim(error_text)) > 0",
            name=op.f("ck_statement_error_text_present"),
        ),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_statement_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_statement_updated_by_present")),
        sa.ForeignKeyConstraint(
            ["statement_run_id"],
            ["statement_run.id"],
            name=op.f("fk_statement_statement_run_id_statement_run"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name=op.f("fk_statement_customer_id_customer"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_statement")),
        sa.UniqueConstraint(
            "customer_id",
            "period_from",
            "period_to",
            "version",
            name="uq_statement_customer_period_version",
        ),
    )
    op.create_index(
        "ix_statement_statement_run_id", "statement", ["statement_run_id"], unique=False
    )
    op.create_index("ix_statement_customer_id", "statement", ["customer_id"], unique=False)

    # -- reminder -------------------------------------------------------------------
    op.create_table(
        "reminder",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("customer_id", sa.UUID(), nullable=False),
        sa.Column("policy_id", sa.UUID(), nullable=False),
        sa.Column("step_id", sa.UUID(), nullable=False),
        sa.Column("step_days_overdue", sa.Integer(), nullable=False),
        sa.Column("interval_days", sa.Integer(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'SUGGESTED'"),
            nullable=False,
        ),
        sa.Column("generation_date", sa.Date(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("issued_by", sa.String(length=100), nullable=True),
        sa.Column("cancel_reason", sa.Text(), nullable=True),
        sa.Column("sha256", sa.String(length=64), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=True),
        *_actor_columns(),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('SUGGESTED', 'ISSUED', 'CANCELLED')",
            name=op.f("ck_reminder_status_allowed"),
        ),
        sa.CheckConstraint(
            "step_days_overdue > 0", name=op.f("ck_reminder_step_days_overdue_positive")
        ),
        sa.CheckConstraint("interval_days >= 1", name=op.f("ck_reminder_interval_days_positive")),
        sa.CheckConstraint(
            "(issued_by IS NULL AND issued_at IS NULL) "
            "OR (length(btrim(issued_by)) > 0 AND issued_at IS NOT NULL)",
            name=op.f("ck_reminder_issued_consistent"),
        ),
        sa.CheckConstraint(
            "cancel_reason IS NULL OR length(btrim(cancel_reason)) > 0",
            name=op.f("ck_reminder_cancel_reason_present"),
        ),
        sa.CheckConstraint(_SHA256_CHECK, name=op.f("ck_reminder_sha256_format")),
        sa.CheckConstraint(_BYTE_SIZE_CHECK, name=op.f("ck_reminder_byte_size_non_negative")),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_reminder_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_reminder_updated_by_present")),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name=op.f("fk_reminder_customer_id_customer"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["policy_id"],
            ["reminder_policy.id"],
            name=op.f("fk_reminder_policy_id_reminder_policy"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["step_id"],
            ["reminder_policy_step.id"],
            name=op.f("fk_reminder_step_id_reminder_policy_step"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reminder")),
    )
    op.create_index("ix_reminder_customer_id", "reminder", ["customer_id"], unique=False)
    op.create_index("ix_reminder_policy_id", "reminder", ["policy_id"], unique=False)
    op.create_index("ix_reminder_step_id", "reminder", ["step_id"], unique=False)
    op.create_index("ix_reminder_generation_date", "reminder", ["generation_date"], unique=False)

    # -- reminder_invoice -------------------------------------------------------------
    op.create_table(
        "reminder_invoice",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("reminder_id", sa.UUID(), nullable=False),
        sa.Column("sales_invoice_id", sa.UUID(), nullable=False),
        sa.Column("step_id", sa.UUID(), nullable=False),
        sa.Column("coverage_status", sa.String(length=20), nullable=False),
        sa.Column("exclusion_reason", sa.Text(), nullable=True),
        sa.Column(
            "open_amount_snapshot",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=False,
        ),
        *_timestamps(),
        sa.CheckConstraint(
            "coverage_status IN ('ACTIVE', 'EXCLUDED', 'DROPPED', 'FREED')",
            name=op.f("ck_reminder_invoice_coverage_status_allowed"),
        ),
        sa.CheckConstraint(
            "open_amount_snapshot >= 0",
            name=op.f("ck_reminder_invoice_open_amount_non_negative"),
        ),
        sa.CheckConstraint(
            "exclusion_reason IS NULL OR length(btrim(exclusion_reason)) > 0",
            name=op.f("ck_reminder_invoice_exclusion_reason_present"),
        ),
        sa.ForeignKeyConstraint(
            ["reminder_id"],
            ["reminder.id"],
            name=op.f("fk_reminder_invoice_reminder_id_reminder"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["sales_invoice_id"],
            ["sales_invoice.id"],
            name=op.f("fk_reminder_invoice_sales_invoice_id_sales_invoice"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["step_id"],
            ["reminder_policy_step.id"],
            name=op.f("fk_reminder_invoice_step_id_reminder_policy_step"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reminder_invoice")),
    )
    op.create_index(
        "uq_reminder_invoice_active_invoice_step",
        "reminder_invoice",
        ["sales_invoice_id", "step_id"],
        unique=True,
        postgresql_where=sa.text("coverage_status = 'ACTIVE'"),
    )
    op.create_index(
        "ix_reminder_invoice_reminder_id", "reminder_invoice", ["reminder_id"], unique=False
    )
    op.create_index(
        "ix_reminder_invoice_sales_invoice_id",
        "reminder_invoice",
        ["sales_invoice_id"],
        unique=False,
    )
    op.create_index("ix_reminder_invoice_step_id", "reminder_invoice", ["step_id"], unique=False)

    # -- invoice_dispute ---------------------------------------------------------------
    op.create_table(
        "invoice_dispute",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("sales_invoice_id", sa.UUID(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'ACTIVE'"),
            nullable=False,
        ),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("outcome", sa.Text(), nullable=True),
        sa.Column("opened_by", sa.String(length=100), nullable=False),
        sa.Column(
            "opened_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("closed_by", sa.String(length=100), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('ACTIVE', 'CLOSED')", name=op.f("ck_invoice_dispute_status_allowed")
        ),
        sa.CheckConstraint(
            "length(btrim(reason)) > 0", name=op.f("ck_invoice_dispute_reason_present")
        ),
        sa.CheckConstraint(
            "outcome IS NULL OR length(btrim(outcome)) > 0",
            name=op.f("ck_invoice_dispute_outcome_present"),
        ),
        sa.CheckConstraint(
            "status = 'ACTIVE' OR outcome IS NOT NULL",
            name=op.f("ck_invoice_dispute_closed_outcome_required"),
        ),
        sa.CheckConstraint(
            "(status = 'ACTIVE' AND closed_by IS NULL AND closed_at IS NULL "
            "AND outcome IS NULL) "
            "OR (status = 'CLOSED' AND length(btrim(closed_by)) > 0 "
            "AND closed_at IS NOT NULL AND length(btrim(outcome)) > 0)",
            name=op.f("ck_invoice_dispute_closure_consistent"),
        ),
        sa.CheckConstraint(
            "length(btrim(opened_by)) > 0", name=op.f("ck_invoice_dispute_opened_by_present")
        ),
        sa.ForeignKeyConstraint(
            ["sales_invoice_id"],
            ["sales_invoice.id"],
            name=op.f("fk_invoice_dispute_sales_invoice_id_sales_invoice"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invoice_dispute")),
    )
    op.create_index(
        "uq_invoice_dispute_active_invoice",
        "invoice_dispute",
        ["sales_invoice_id"],
        unique=True,
        postgresql_where=sa.text("status = 'ACTIVE'"),
    )
    op.create_index(
        "ix_invoice_dispute_sales_invoice_id", "invoice_dispute", ["sales_invoice_id"], unique=False
    )

    # -- promise_to_pay ------------------------------------------------------------------
    op.create_table(
        "promise_to_pay",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("customer_id", sa.UUID(), nullable=False),
        sa.Column("promised_date", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(18, 4), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default=sa.text("'ACTIVE'"),
            nullable=False,
        ),
        sa.Column("fulfilled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("fulfilled_by", sa.String(length=100), nullable=True),
        sa.Column("broken_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("broken_by", sa.String(length=100), nullable=True),
        sa.Column("broken_reason", sa.Text(), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_by", sa.String(length=100), nullable=True),
        sa.Column("cancel_reason", sa.Text(), nullable=True),
        *_actor_columns(),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('ACTIVE', 'FULFILLED', 'BROKEN', 'CANCELLED')",
            name=op.f("ck_promise_to_pay_status_allowed"),
        ),
        sa.CheckConstraint("amount > 0", name=op.f("ck_promise_to_pay_amount_positive")),
        sa.CheckConstraint(
            "note IS NULL OR length(btrim(note)) > 0",
            name=op.f("ck_promise_to_pay_note_present"),
        ),
        sa.CheckConstraint(
            "(fulfilled_by IS NULL AND fulfilled_at IS NULL) "
            "OR (length(btrim(fulfilled_by)) > 0 AND fulfilled_at IS NOT NULL)",
            name=op.f("ck_promise_to_pay_fulfilled_consistent"),
        ),
        sa.CheckConstraint(
            "(broken_by IS NULL AND broken_at IS NULL) "
            "OR (length(btrim(broken_by)) > 0 AND broken_at IS NOT NULL)",
            name=op.f("ck_promise_to_pay_broken_consistent"),
        ),
        sa.CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL)",
            name=op.f("ck_promise_to_pay_cancelled_consistent"),
        ),
        sa.CheckConstraint(
            "broken_reason IS NULL OR length(btrim(broken_reason)) > 0",
            name=op.f("ck_promise_to_pay_broken_reason_present"),
        ),
        sa.CheckConstraint(
            "cancel_reason IS NULL OR length(btrim(cancel_reason)) > 0",
            name=op.f("ck_promise_to_pay_cancel_reason_present"),
        ),
        sa.CheckConstraint(_CREATED_BY_CHECK, name=op.f("ck_promise_to_pay_created_by_present")),
        sa.CheckConstraint(_UPDATED_BY_CHECK, name=op.f("ck_promise_to_pay_updated_by_present")),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name=op.f("fk_promise_to_pay_customer_id_customer"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_promise_to_pay")),
    )
    op.create_index(
        "uq_promise_to_pay_active_customer",
        "promise_to_pay",
        ["customer_id"],
        unique=True,
        postgresql_where=sa.text("status = 'ACTIVE'"),
    )
    op.create_index(
        "ix_promise_to_pay_customer_id", "promise_to_pay", ["customer_id"], unique=False
    )

    # -- seeds (FK-safe order: template, policy, then steps) ---------------------------
    op.execute(
        """
        INSERT INTO message_template (id, code, subject, body, is_active, version,
                                      created_by, updated_by)
        VALUES (gen_random_uuid(), 'DEFAULT_REMINDER', 'Payment reminder',
                'Dear {{customer_name}}, our records show a closing balance of '
                '{{closing_balance}} for the period {{statement_period}}. '
                'The overdue amount is {{overdue_amount}}, oldest due '
                '{{oldest_due_date}}. Please arrange payment.',
                true, 1, 'system', 'system')
        """
    )
    op.execute(
        """
        INSERT INTO reminder_policy (id, name, is_active, version, created_by, updated_by)
        VALUES (gen_random_uuid(), 'Standard Credit Control', true, 1, 'system', 'system')
        """
    )
    op.execute(
        """
        INSERT INTO reminder_policy_step (id, policy_id, template_id, days_overdue,
                                          interval_days, is_active)
        SELECT gen_random_uuid(), p.id, t.id, v.days, 7, true
        FROM reminder_policy p
        CROSS JOIN message_template t
        CROSS JOIN (VALUES (1), (7), (14)) AS v(days)
        WHERE p.name = 'Standard Credit Control' AND t.code = 'DEFAULT_REMINDER'
        """
    )


def downgrade() -> None:
    # Seeds first (FK-safe), then tables in reverse dependency order.
    op.execute(
        """
        DELETE FROM reminder_policy_step
        WHERE policy_id IN (
            SELECT id FROM reminder_policy WHERE name = 'Standard Credit Control'
        )
        """
    )
    op.execute("DELETE FROM reminder_policy WHERE name = 'Standard Credit Control'")
    op.execute("DELETE FROM message_template WHERE code = 'DEFAULT_REMINDER'")

    op.drop_table("promise_to_pay")
    op.drop_table("invoice_dispute")
    op.drop_table("reminder_invoice")
    op.drop_table("reminder")
    op.drop_table("statement")
    op.drop_table("statement_run")
    op.drop_table("reminder_policy_step")
    op.drop_table("reminder_policy")
    op.drop_table("message_template")
