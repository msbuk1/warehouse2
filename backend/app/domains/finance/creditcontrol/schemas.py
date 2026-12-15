"""Credit-control API schemas (feature 25: preview + statement runs)."""

from __future__ import annotations

import uuid
from datetime import date as date_type
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StatementLineOut(BaseModel):
    """One statement line in preview JSON."""

    model_config = ConfigDict(from_attributes=True)

    type: str
    date: date_type
    reference: str
    due_date: date_type | None
    debit: Decimal
    credit: Decimal
    running_balance: Decimal


class StatementAgeingOut(BaseModel):
    """Ageing buckets as at the statement end date."""

    model_config = ConfigDict(from_attributes=True)

    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal
    as_at: date_type


class StatementPreviewOut(BaseModel):
    """Built statement preview: opening, lines, closing and ageing."""

    model_config = ConfigDict(from_attributes=True)

    customer_id: uuid.UUID
    period_from: date_type
    period_to: date_type
    opening_balance: Decimal
    closing_balance: Decimal
    lines: list[StatementLineOut]
    ageing: StatementAgeingOut
    credit_held_footer: Decimal


# ---------------------------------------------------------------------------
# Statement runs (chunk 2)
# ---------------------------------------------------------------------------


class StatementSelectionIn(BaseModel):
    """Who a run covers: ALL customers, one GROUP, or an explicit LIST."""

    kind: Literal["ALL", "GROUP", "LIST"]
    customer_group_id: uuid.UUID | None = None
    customer_ids: list[uuid.UUID] = Field(default_factory=list)

    @model_validator(mode="after")
    def _kind_fields(self) -> StatementSelectionIn:
        if self.kind == "GROUP" and self.customer_group_id is None:
            raise ValueError("GROUP selection requires customer_group_id.")
        if self.kind == "LIST" and not self.customer_ids:
            raise ValueError("LIST selection requires customer_ids.")
        return self


class StatementRunCreate(BaseModel):
    """Create a statement run for an inclusive period."""

    period_from: date_type
    period_to: date_type
    selection: StatementSelectionIn

    @model_validator(mode="after")
    def _period_order(self) -> StatementRunCreate:
        if self.period_from > self.period_to:
            raise ValueError("period_from must be on or before period_to.")
        return self


class StatementRunCreatedOut(BaseModel):
    """202 acknowledgement for a queued statement run."""

    run_id: uuid.UUID
    job_id: uuid.UUID
    statement_count: int
    period_from: date_type
    period_to: date_type


class StatementRunRetryOut(BaseModel):
    """202 acknowledgement for a retry of the failed statements."""

    run_id: uuid.UUID
    job_id: uuid.UUID
    reset_count: int


class StatementCountsOut(BaseModel):
    """Per-status statement counts inside one run."""

    total: int
    rendered: int
    failed: int
    pending: int


class StatementOut(BaseModel):
    """Stored statement snapshot (summary shape for lists and run detail)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    statement_run_id: uuid.UUID
    customer_id: uuid.UUID
    version: int
    period_from: date_type
    period_to: date_type
    opening_balance: Decimal
    closing_balance: Decimal
    ageing: StatementAgeingOut
    customer_name: str | None = None
    customer_address_line1: str | None = None
    customer_address_line2: str | None = None
    customer_city: str | None = None
    customer_county: str | None = None
    customer_postcode: str | None = None
    customer_country_code: str | None = None
    sha256: str | None = None
    byte_size: int | None = None
    status: str
    error_text: str | None = None


class StatementDetailOut(StatementOut):
    """Stored snapshot plus freshly rebuilt lines and credit-held footer."""

    lines: list[StatementLineOut]
    credit_held_footer: Decimal


class StatementRunOut(BaseModel):
    """Run fields plus linked-job state, statement summaries and counts."""

    id: uuid.UUID
    run_id: uuid.UUID
    job_id: uuid.UUID | None = None
    period_from: date_type
    period_to: date_type
    selection_kind: str
    customer_group_id: uuid.UUID | None = None
    customer_ids: list[uuid.UUID] | None = None
    job_status: str | None = None
    job_progress: int | None = None
    job_error: str | None = None
    statements: list[StatementOut]
    counts: StatementCountsOut


# ---------------------------------------------------------------------------
# Disputes, promises and account history (chunk 3)
# ---------------------------------------------------------------------------


class DisputeCreateRequest(BaseModel):
    """Open a dispute against a sales invoice (R2R-74)."""

    reason: str = Field(min_length=1)


class DisputeCloseRequest(BaseModel):
    """Close a dispute with its outcome (trimmed, at least 3 chars)."""

    outcome: str = Field(min_length=1)


class DisputeOut(BaseModel):
    """One invoice dispute as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sales_invoice_id: uuid.UUID
    status: str
    reason: str
    outcome: str | None = None
    opened_by: str
    opened_at: datetime
    closed_by: str | None = None
    closed_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class PromiseCreateRequest(BaseModel):
    """Record a promise to pay for a customer (R2R-74)."""

    promised_date: date_type
    amount: Decimal = Field(gt=0)
    note: str | None = Field(default=None, max_length=1000)


class PromiseCancelRequest(BaseModel):
    """Cancel an active promise; a reason is required."""

    reason: str = Field(min_length=1)


class PromiseBreakRequest(BaseModel):
    """Manually break an active promise; the reason is optional."""

    reason: str | None = Field(default=None, max_length=1000)


class PromiseOut(BaseModel):
    """One promise to pay; ``is_overdue`` is computed, never stored."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    customer_id: uuid.UUID
    promised_date: date_type
    amount: Decimal
    note: str | None = None
    status: str
    fulfilled_at: datetime | None = None
    fulfilled_by: str | None = None
    broken_at: datetime | None = None
    broken_by: str | None = None
    broken_reason: str | None = None
    cancelled_at: datetime | None = None
    cancelled_by: str | None = None
    cancel_reason: str | None = None
    is_overdue: bool = False
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class AccountHistoryEntryOut(BaseModel):
    """One merged account-history entry (chunk 3).

    ``kind`` is one of statement/reminder/dispute/promise/hold; the
    kind-specific fields are populated only for their own kind and are
    ``None`` otherwise.
    """

    kind: Literal["statement", "reminder", "dispute", "promise", "hold"]
    occurred_at: datetime
    id: str
    title: str | None = None
    status: str | None = None
    # Statement fields.
    period_from: date_type | None = None
    period_to: date_type | None = None
    version: int | None = None
    closing_balance: Decimal | None = None
    # Reminder fields.
    step_days_overdue: int | None = None
    interval_days: int | None = None
    # Dispute fields.
    sales_invoice_id: uuid.UUID | None = None
    reason: str | None = None
    outcome: str | None = None
    opened_at: datetime | None = None
    closed_at: datetime | None = None
    # Promise fields.
    promised_date: date_type | None = None
    amount: Decimal | None = None
    note: str | None = None
    # Hold fields (from the partners audit stream).
    action: str | None = None
    actor: str | None = None


# ---------------------------------------------------------------------------
# Reminder policies, templates and reminders (chunk 4)
# ---------------------------------------------------------------------------


class MessageTemplateCreateRequest(BaseModel):
    """Create a message template; merge tokens are validated on save."""

    code: str = Field(min_length=1, max_length=50)
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1)
    is_active: bool = True


class MessageTemplatePatchRequest(BaseModel):
    """Patch a template; ``code`` may only echo its current value."""

    code: str | None = Field(default=None, max_length=50)
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = None
    is_active: bool | None = None


class MessageTemplateOut(BaseModel):
    """One message template."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    subject: str
    body: str
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ReminderPolicyCreateRequest(BaseModel):
    """Create an inactive reminder policy (activation is a separate command)."""

    name: str = Field(min_length=1, max_length=100)


class ReminderPolicyPatchRequest(BaseModel):
    """Rename a reminder policy; activation only via ``/activate``."""

    name: str | None = Field(default=None, min_length=1, max_length=100)


class ReminderPolicyStepCreateRequest(BaseModel):
    """Add one ordered step to a policy."""

    days_overdue: int = Field(gt=0)
    interval_days: int = Field(ge=1)
    template_id: uuid.UUID
    is_active: bool = True


class ReminderPolicyStepPatchRequest(BaseModel):
    """Patch one step; omitted fields stay unchanged."""

    days_overdue: int | None = Field(default=None, gt=0)
    interval_days: int | None = Field(default=None, ge=1)
    template_id: uuid.UUID | None = None
    is_active: bool | None = None


class ReminderPolicyStepOut(BaseModel):
    """One ordered reminder-policy step."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    policy_id: uuid.UUID
    template_id: uuid.UUID
    days_overdue: int
    interval_days: int
    is_active: bool
    created_at: datetime
    updated_at: datetime


class ReminderPolicyOut(BaseModel):
    """One reminder policy with its steps in days-overdue order."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime
    steps: list[ReminderPolicyStepOut] = Field(default_factory=list)


class ReminderCancelRequest(BaseModel):
    """Cancel a suggested reminder; a reason is required."""

    reason: str = Field(min_length=1)


class ReminderOut(BaseModel):
    """One reminder suggestion/issue (summary shape)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    customer_id: uuid.UUID
    policy_id: uuid.UUID
    step_id: uuid.UUID
    step_days_overdue: int
    interval_days: int
    status: str
    generation_date: date_type
    issued_at: datetime | None = None
    issued_by: str | None = None
    cancel_reason: str | None = None
    sha256: str | None = None
    byte_size: int | None = None
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ReminderInvoiceOut(BaseModel):
    """One per-invoice coverage row on a reminder, enriched with invoice facts."""

    id: uuid.UUID
    reminder_id: uuid.UUID
    sales_invoice_id: uuid.UUID
    step_id: uuid.UUID
    coverage_status: str
    exclusion_reason: str | None = None
    open_amount_snapshot: Decimal
    sales_invoice_number: str | None = None
    due_date: date_type | None = None


class ReminderDetailOut(ReminderOut):
    """Reminder plus its invoice coverage rows and template fields.

    ``template_subject``/``template_body`` are the step template's current
    fields (the schema stores no subject/body snapshot column); the totals
    summarise the ACTIVE-covered invoices.
    """

    invoices: list[ReminderInvoiceOut] = Field(default_factory=list)
    template_code: str | None = None
    template_subject: str | None = None
    template_body: str | None = None
    overdue_amount: Decimal = Decimal("0")
    oldest_due_date: date_type | None = None


__all__: list[str] = [
    "AccountHistoryEntryOut",
    "DisputeCloseRequest",
    "DisputeCreateRequest",
    "DisputeOut",
    "MessageTemplateCreateRequest",
    "MessageTemplateOut",
    "MessageTemplatePatchRequest",
    "PromiseBreakRequest",
    "PromiseCancelRequest",
    "PromiseCreateRequest",
    "PromiseOut",
    "ReminderCancelRequest",
    "ReminderDetailOut",
    "ReminderInvoiceOut",
    "ReminderOut",
    "ReminderPolicyCreateRequest",
    "ReminderPolicyOut",
    "ReminderPolicyPatchRequest",
    "ReminderPolicyStepCreateRequest",
    "ReminderPolicyStepOut",
    "ReminderPolicyStepPatchRequest",
    "StatementAgeingOut",
    "StatementCountsOut",
    "StatementDetailOut",
    "StatementLineOut",
    "StatementOut",
    "StatementPreviewOut",
    "StatementRunCreate",
    "StatementRunCreatedOut",
    "StatementRunOut",
    "StatementRunRetryOut",
    "StatementSelectionIn",
]
