"""Customer statement and credit-control tables (feature 25, chunk 1).

Schema only this chunk (no worker/PDF/runs yet): message templates, the
reminder policy and its ordered steps, statement runs and versioned
statements, reminders with their per-invoice coverage history, invoice
disputes and promises to pay. All foreign keys are RESTRICT (reminders and
statements are immutable history) and every FK column is manually indexed.

``StatementRun`` deliberately carries no status column: run state is derived
from its linked platform ``job`` row (chunk 2 fills ``job_id``; it is nullable
now so the schema lands before the run worker exists).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import ZERO, Money
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

STATEMENT_SELECTION_KINDS = ("ALL", "GROUP", "LIST")
_selection_kind_sql = ", ".join(f"'{value}'" for value in STATEMENT_SELECTION_KINDS)

STATEMENT_STATUSES = ("PENDING", "RENDERED", "FAILED")
_statement_status_sql = ", ".join(f"'{value}'" for value in STATEMENT_STATUSES)

REMINDER_STATUSES = ("SUGGESTED", "ISSUED", "CANCELLED")
_reminder_status_sql = ", ".join(f"'{value}'" for value in REMINDER_STATUSES)

COVERAGE_STATUSES = ("ACTIVE", "EXCLUDED", "DROPPED", "FREED")
_coverage_status_sql = ", ".join(f"'{value}'" for value in COVERAGE_STATUSES)

DISPUTE_STATUSES = ("ACTIVE", "CLOSED")
_dispute_status_sql = ", ".join(f"'{value}'" for value in DISPUTE_STATUSES)

PROMISE_STATUSES = ("ACTIVE", "FULFILLED", "BROKEN", "CANCELLED")
_promise_status_sql = ", ".join(f"'{value}'" for value in PROMISE_STATUSES)


class MessageTemplate(Base, MasterDataMixin):
    """One reminder/covering message template with merge fields (R2R-72)."""

    __tablename__ = "message_template"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(50), nullable=False)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_message_template_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 50", name="code_present"),
        CheckConstraint("length(btrim(subject)) BETWEEN 1 AND 200", name="subject_present"),
        CheckConstraint("length(btrim(body)) > 0", name="body_present"),
    )


class ReminderPolicy(Base, MasterDataMixin):
    """One ordered reminder policy; at most one row is active (R2R-72)."""

    __tablename__ = "reminder_policy"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)

    steps: Mapped[list[ReminderPolicyStep]] = relationship(
        back_populates="policy",
        order_by="ReminderPolicyStep.days_overdue",
    )

    __table_args__ = master_data_table_args(
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        Index(
            "uq_reminder_policy_single_active",
            "is_active",
            unique=True,
            postgresql_where=text("is_active"),
        ),
    )


class ReminderPolicyStep(Base, TimestampMixin):
    """One ordered step: template at ``days_overdue``, then every interval."""

    __tablename__ = "reminder_policy_step"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    policy_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reminder_policy.id", ondelete="RESTRICT"),
        nullable=False,
    )
    template_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("message_template.id", ondelete="RESTRICT"),
        nullable=False,
    )
    days_overdue: Mapped[int] = mapped_column(Integer, nullable=False)
    interval_days: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )

    policy: Mapped[ReminderPolicy] = relationship(back_populates="steps")
    template: Mapped[MessageTemplate] = relationship()

    __table_args__ = (
        UniqueConstraint("policy_id", "days_overdue", name="uq_reminder_policy_step_policy_days"),
        CheckConstraint("days_overdue > 0", name="days_overdue_positive"),
        CheckConstraint("interval_days >= 1", name="interval_days_positive"),
        Index("ix_reminder_policy_step_policy_id", "policy_id"),
        Index("ix_reminder_policy_step_template_id", "template_id"),
    )


class StatementRun(Base, TimestampMixin):
    """One statement run; status is derived from the linked job (no column)."""

    __tablename__ = "statement_run"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # Chunk 2 fills this when the run is queued as a job; UNIQUE so one job
    # drives at most one run.
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("job.id", ondelete="RESTRICT"),
        nullable=True,
    )
    period_from: Mapped[date] = mapped_column(Date, nullable=False)
    period_to: Mapped[date] = mapped_column(Date, nullable=False)
    selection_kind: Mapped[str] = mapped_column(String(20), nullable=False)
    customer_group_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer_group.id", ondelete="RESTRICT"),
        nullable=True,
    )
    customer_ids: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )

    __table_args__ = (
        UniqueConstraint("job_id", name="uq_statement_run_job_id"),
        CheckConstraint(
            f"selection_kind IN ({_selection_kind_sql})", name="selection_kind_allowed"
        ),
        CheckConstraint("period_from <= period_to", name="period_range_consistent"),
        CheckConstraint(
            "customer_ids IS NULL OR jsonb_typeof(customer_ids) = 'array'",
            name="customer_ids_array",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_statement_run_job_id", "job_id"),
        Index("ix_statement_run_customer_group_id", "customer_group_id"),
        Index("ix_statement_run_period_from", "period_from"),
    )


class Statement(Base, TimestampMixin):
    """One versioned customer statement for one run and period (R2R-71)."""

    __tablename__ = "statement"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    statement_run_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("statement_run.id", ondelete="RESTRICT"),
        nullable=False,
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    period_from: Mapped[date] = mapped_column(Date, nullable=False)
    period_to: Mapped[date] = mapped_column(Date, nullable=False)
    opening_balance: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    closing_balance: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    ageing_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    # Customer address snapshot frozen at render (X-33), mirroring the sales
    # invoice snapshot column names exactly.
    customer_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    customer_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    byte_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PENDING", server_default=text("'PENDING'")
    )
    error_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    rendered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )

    __table_args__ = (
        UniqueConstraint(
            "customer_id",
            "period_from",
            "period_to",
            "version",
            name="uq_statement_customer_period_version",
        ),
        CheckConstraint(f"status IN ({_statement_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("period_from <= period_to", name="period_range_consistent"),
        CheckConstraint("jsonb_typeof(ageing_snapshot) = 'object'", name="ageing_object"),
        CheckConstraint(
            "customer_name IS NULL OR length(btrim(customer_name)) BETWEEN 1 AND 200",
            name="customer_name_present",
        ),
        CheckConstraint(
            "customer_address_line1 IS NULL "
            "OR length(btrim(customer_address_line1)) BETWEEN 1 AND 200",
            name="customer_address_line1_present",
        ),
        CheckConstraint(
            "customer_address_line2 IS NULL "
            "OR length(btrim(customer_address_line2)) BETWEEN 1 AND 200",
            name="customer_address_line2_present",
        ),
        CheckConstraint(
            "customer_city IS NULL OR length(btrim(customer_city)) BETWEEN 1 AND 100",
            name="customer_city_present",
        ),
        CheckConstraint(
            "customer_county IS NULL OR length(btrim(customer_county)) BETWEEN 1 AND 100",
            name="customer_county_present",
        ),
        CheckConstraint(
            "customer_postcode IS NULL OR length(btrim(customer_postcode)) BETWEEN 1 AND 20",
            name="customer_postcode_present",
        ),
        CheckConstraint(
            "customer_country_code IS NULL OR (length(customer_country_code) = 2 "
            "AND customer_country_code = upper(customer_country_code))",
            name="customer_country_code_format",
        ),
        CheckConstraint("sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'", name="sha256_format"),
        CheckConstraint("byte_size IS NULL OR byte_size >= 0", name="byte_size_non_negative"),
        CheckConstraint(
            "error_text IS NULL OR length(btrim(error_text)) > 0", name="error_text_present"
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_statement_statement_run_id", "statement_run_id"),
        Index("ix_statement_customer_id", "customer_id"),
    )


class Reminder(Base, TimestampMixin):
    """One per-customer reminder suggestion/issue under a policy step."""

    __tablename__ = "reminder"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    policy_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reminder_policy.id", ondelete="RESTRICT"),
        nullable=False,
    )
    step_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reminder_policy_step.id", ondelete="RESTRICT"),
        nullable=False,
    )
    step_days_overdue: Mapped[int] = mapped_column(Integer, nullable=False)
    interval_days: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SUGGESTED", server_default=text("'SUGGESTED'")
    )
    generation_date: Mapped[date] = mapped_column(Date, nullable=False)
    issued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    issued_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    byte_size: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )

    invoices: Mapped[list[ReminderInvoice]] = relationship(
        back_populates="reminder",
        order_by="ReminderInvoice.sales_invoice_id",
    )

    __table_args__ = (
        CheckConstraint(f"status IN ({_reminder_status_sql})", name="status_allowed"),
        CheckConstraint("step_days_overdue > 0", name="step_days_overdue_positive"),
        CheckConstraint("interval_days >= 1", name="interval_days_positive"),
        CheckConstraint(
            "(issued_by IS NULL AND issued_at IS NULL) "
            "OR (length(btrim(issued_by)) > 0 AND issued_at IS NOT NULL)",
            name="issued_consistent",
        ),
        CheckConstraint(
            "cancel_reason IS NULL OR length(btrim(cancel_reason)) > 0",
            name="cancel_reason_present",
        ),
        CheckConstraint("sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'", name="sha256_format"),
        CheckConstraint("byte_size IS NULL OR byte_size >= 0", name="byte_size_non_negative"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_reminder_customer_id", "customer_id"),
        Index("ix_reminder_policy_id", "policy_id"),
        Index("ix_reminder_step_id", "step_id"),
        Index("ix_reminder_generation_date", "generation_date"),
    )


class ReminderInvoice(Base, TimestampMixin):
    """Per-invoice coverage row on a reminder (immutable history, R2R-73)."""

    __tablename__ = "reminder_invoice"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    reminder_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reminder.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sales_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    step_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reminder_policy_step.id", ondelete="RESTRICT"),
        nullable=False,
    )
    coverage_status: Mapped[str] = mapped_column(String(20), nullable=False)
    exclusion_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    open_amount_snapshot: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )

    reminder: Mapped[Reminder] = relationship(back_populates="invoices")

    __table_args__ = (
        CheckConstraint(
            f"coverage_status IN ({_coverage_status_sql})", name="coverage_status_allowed"
        ),
        CheckConstraint("open_amount_snapshot >= 0", name="open_amount_non_negative"),
        CheckConstraint(
            "exclusion_reason IS NULL OR length(btrim(exclusion_reason)) > 0",
            name="exclusion_reason_present",
        ),
        Index(
            "uq_reminder_invoice_active_invoice_step",
            "sales_invoice_id",
            "step_id",
            unique=True,
            postgresql_where=text("coverage_status = 'ACTIVE'"),
        ),
        Index("ix_reminder_invoice_reminder_id", "reminder_id"),
        Index("ix_reminder_invoice_sales_invoice_id", "sales_invoice_id"),
        Index("ix_reminder_invoice_step_id", "step_id"),
    )


class InvoiceDispute(Base, TimestampMixin):
    """One dispute against a sales invoice; at most one ACTIVE (R2R-74)."""

    __tablename__ = "invoice_dispute"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_invoice_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_invoice.id", ondelete="RESTRICT"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="ACTIVE", server_default=text("'ACTIVE'")
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    outcome: Mapped[str | None] = mapped_column(Text, nullable=True)
    opened_by: Mapped[str] = mapped_column(String(100), nullable=False)
    opened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(f"status IN ({_dispute_status_sql})", name="status_allowed"),
        CheckConstraint("length(btrim(reason)) > 0", name="reason_present"),
        CheckConstraint("outcome IS NULL OR length(btrim(outcome)) > 0", name="outcome_present"),
        CheckConstraint("status = 'ACTIVE' OR outcome IS NOT NULL", name="closed_outcome_required"),
        CheckConstraint(
            "(status = 'ACTIVE' AND closed_by IS NULL AND closed_at IS NULL "
            "AND outcome IS NULL) "
            "OR (status = 'CLOSED' AND length(btrim(closed_by)) > 0 "
            "AND closed_at IS NOT NULL AND length(btrim(outcome)) > 0)",
            name="closure_consistent",
        ),
        CheckConstraint("length(btrim(opened_by)) > 0", name="opened_by_present"),
        Index(
            "uq_invoice_dispute_active_invoice",
            "sales_invoice_id",
            unique=True,
            postgresql_where=text("status = 'ACTIVE'"),
        ),
        Index("ix_invoice_dispute_sales_invoice_id", "sales_invoice_id"),
    )


class PromiseToPay(Base, TimestampMixin):
    """One promise to pay against a customer; at most one ACTIVE (R2R-74)."""

    __tablename__ = "promise_to_pay"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    promised_date: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="ACTIVE", server_default=text("'ACTIVE'")
    )
    fulfilled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    fulfilled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    broken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    broken_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    broken_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )

    __table_args__ = (
        CheckConstraint(f"status IN ({_promise_status_sql})", name="status_allowed"),
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint("note IS NULL OR length(btrim(note)) > 0", name="note_present"),
        CheckConstraint(
            "(fulfilled_by IS NULL AND fulfilled_at IS NULL) "
            "OR (length(btrim(fulfilled_by)) > 0 AND fulfilled_at IS NOT NULL)",
            name="fulfilled_consistent",
        ),
        CheckConstraint(
            "(broken_by IS NULL AND broken_at IS NULL) "
            "OR (length(btrim(broken_by)) > 0 AND broken_at IS NOT NULL)",
            name="broken_consistent",
        ),
        CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL)",
            name="cancelled_consistent",
        ),
        CheckConstraint(
            "broken_reason IS NULL OR length(btrim(broken_reason)) > 0",
            name="broken_reason_present",
        ),
        CheckConstraint(
            "cancel_reason IS NULL OR length(btrim(cancel_reason)) > 0",
            name="cancel_reason_present",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index(
            "uq_promise_to_pay_active_customer",
            "customer_id",
            unique=True,
            postgresql_where=text("status = 'ACTIVE'"),
        ),
        Index("ix_promise_to_pay_customer_id", "customer_id"),
    )


__all__ = [
    "COVERAGE_STATUSES",
    "DISPUTE_STATUSES",
    "PROMISE_STATUSES",
    "REMINDER_STATUSES",
    "STATEMENT_SELECTION_KINDS",
    "STATEMENT_STATUSES",
    "InvoiceDispute",
    "MessageTemplate",
    "PromiseToPay",
    "Reminder",
    "ReminderInvoice",
    "ReminderPolicy",
    "ReminderPolicyStep",
    "Statement",
    "StatementRun",
]
