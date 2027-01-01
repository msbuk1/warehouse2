"""Pydantic request/response models for ledger endpoints (feature 06).

Shapes match ``frontend/src/features/ledger/api.ts`` exactly: money crosses
the boundary as decimal strings (Pydantic serialises ``Decimal`` as a JSON
string), journal lines carry the account code/name snapshot, fiscal years
embed their periods and VAT codes embed their rates.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.api.deps import PageMeta
from app.domains.finance.ledger.models import ACCOUNT_TYPES, VAT_CATEGORIES

AccountType = Literal["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]
JournalStatus = Literal["POSTED", "REVERSED"]
PeriodStatus = Literal["OPEN", "CLOSED"]
FiscalYearStatus = Literal["OPEN", "CLOSED"]
VatCategory = Literal["standard", "reduced", "zero", "exempt", "outside-scope"]
VatAppliesTo = Literal["SALES", "PURCHASE", "BOTH"]
RecurringFrequency = Literal["MONTHLY", "QUARTERLY", "ANNUAL"]
RecurringRunStatus = Literal["SUGGESTED", "POSTED", "SKIPPED"]
ScheduledReversalStatus = Literal["SCHEDULED", "POSTED", "EXCEPTION", "CANCELLED"]

assert ACCOUNT_TYPES == ("ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE")
assert VAT_CATEGORIES == ("standard", "reduced", "zero", "exempt", "outside-scope")


# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------


class AccountOut(BaseModel):
    """An account as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    description: str | None
    account_type: str
    parent_id: uuid.UUID | None
    is_header: bool
    is_control: bool
    is_system: bool
    is_active: bool
    report_category: str | None = None


class AccountCreateRequest(BaseModel):
    """Create an account in the chart."""

    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    account_type: AccountType
    parent_id: uuid.UUID | None = None
    is_header: bool = False
    is_control: bool = False
    is_active: bool = True
    report_category: str | None = None


class AccountUpdateRequest(BaseModel):
    """Change editable account fields; ``code`` may only repeat the current code."""

    code: str | None = Field(default=None, min_length=1, max_length=20)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    account_type: AccountType | None = None
    parent_id: uuid.UUID | None = None
    is_header: bool | None = None
    is_control: bool | None = None
    is_active: bool | None = None
    report_category: str | None = None


# ---------------------------------------------------------------------------
# Journals
# ---------------------------------------------------------------------------


class JournalLineDimensionOut(BaseModel):
    """One captured accounting dimension on a posted journal line (06D, DIM-02)."""

    model_config = ConfigDict(from_attributes=True)

    dimension_id: uuid.UUID
    dimension_code: str
    value_id: uuid.UUID
    value_code: str
    source: str


class JournalLineOut(BaseModel):
    """A journal line as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    account_id: uuid.UUID
    account_code: str
    account_name: str
    debit: Decimal
    credit: Decimal
    description: str | None
    dimensions: list[JournalLineDimensionOut] = Field(default_factory=list)


class JournalOut(BaseModel):
    """A posted journal with its lines, balanced totals and links."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    journal_number: str | None
    document_date: date
    accounting_date: date
    description: str | None
    status: str
    is_closing: bool
    closing_fiscal_year_id: uuid.UUID | None
    reverses_id: uuid.UUID | None
    reversed_by_id: uuid.UUID | None
    total_debit: Decimal
    total_credit: Decimal
    source_type: str | None
    source_id: str | None
    determination_rule_id: uuid.UUID | None = None
    determination_trace: list[dict[str, Any]] | None = None
    created_at: datetime
    lines: list[JournalLineOut]


class JournalLineDimensionInput(BaseModel):
    """One explicit dimension value chosen for a journal line (06D, source LINE)."""

    dimension_id: uuid.UUID
    value_id: uuid.UUID


class JournalLineRequest(BaseModel):
    """One line of a manual journal posting."""

    account_id: uuid.UUID
    debit: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    credit: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    description: str | None = Field(default=None, max_length=255)
    dimensions: list[JournalLineDimensionInput] = Field(default_factory=list)


class JournalCreateRequest(BaseModel):
    """Post a manual journal; it posts at entry, there is no draft state."""

    document_date: date
    accounting_date: date | None = None
    description: str | None = Field(default=None, max_length=255)
    lines: list[JournalLineRequest] = Field(min_length=1)


class JournalReverseRequest(BaseModel):
    """Reverse a posted journal by posting its mirror image."""

    accounting_date: date | None = None
    description: str | None = Field(default=None, max_length=255)


# ---------------------------------------------------------------------------
# Account balance and movement history (read-only reporting slice)
# ---------------------------------------------------------------------------


class AccountBalanceOut(BaseModel):
    """An account's (or header subtree's) balance as at a date, on its normal side."""

    account_id: uuid.UUID
    account_code: str
    account_name: str
    account_type: str
    is_header: bool
    normal_side: Literal["DEBIT", "CREDIT"]
    as_at: date
    balance: Decimal
    total_debit: Decimal
    total_credit: Decimal


class AccountMovementOut(BaseModel):
    """One journal line in an account's movement history, with running balance."""

    journal_line_id: uuid.UUID
    line_number: int
    account_id: uuid.UUID
    account_code: str
    account_name: str
    accounting_date: date
    document_date: date
    journal_id: uuid.UUID
    journal_number: str | None
    journal_description: str | None
    journal_status: str
    is_closing: bool
    source_type: str | None
    source_id: str | None
    reverses_id: uuid.UUID | None
    reversed_by_id: uuid.UUID | None
    description: str | None
    debit: Decimal
    credit: Decimal
    running_balance: Decimal
    dimensions: list[JournalLineDimensionOut] = Field(default_factory=list)


class AccountMovementsOut(BaseModel):
    """A page of movement history plus opening/closing and in-range totals."""

    account_id: uuid.UUID
    account_code: str
    account_name: str
    account_type: str
    is_header: bool
    normal_side: Literal["DEBIT", "CREDIT"]
    from_date: date | None
    to_date: date | None
    opening_balance: Decimal
    closing_balance: Decimal
    total_debit: Decimal
    total_credit: Decimal
    data: list[AccountMovementOut]
    pagination: PageMeta


# ---------------------------------------------------------------------------
# Fiscal calendar and settings
# ---------------------------------------------------------------------------


class PeriodOut(BaseModel):
    """An accounting period as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    fiscal_year_id: uuid.UUID
    period_number: int
    start_date: date
    end_date: date
    status: str
    ar_cutoff_date: date | None
    ap_cutoff_date: date | None


class FiscalYearOut(BaseModel):
    """A fiscal year with its 12 periods."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str | None
    start_month: int
    start_date: date
    end_date: date
    status: str
    periods: list[PeriodOut]


class FiscalYearCreateRequest(BaseModel):
    """Generate the next fiscal year; omitted fields fall back to settings."""

    start_month: int | None = Field(default=None, ge=1, le=12)


class AccountingSettingsOut(BaseModel):
    """Company accounting settings (single row)."""

    model_config = ConfigDict(from_attributes=True)

    fiscal_year_start_month: int
    ap_cutoff_days: int
    grni_account_id: uuid.UUID | None
    vat_clearing_account_id: uuid.UUID | None
    year_end_clearing_account_id: uuid.UUID | None
    payment_run_sun: str | None
    originating_sort_code: str | None
    originating_account_number: str | None
    over_receipt_tolerance_percent: Decimal = Decimal("0")
    over_receipt_tolerance_quantity: Decimal = Decimal("0")
    invoice_price_tolerance_percent: Decimal = Decimal("0")
    sales_leadtime_days: int = 5


class AccountingSettingsUpdateRequest(BaseModel):
    """Change calendar, company-account and payment-origin settings."""

    fiscal_year_start_month: int | None = Field(default=None, ge=1, le=12)
    ap_cutoff_days: int | None = Field(default=None, ge=0)
    grni_account_id: uuid.UUID | None = None
    vat_clearing_account_id: uuid.UUID | None = None
    year_end_clearing_account_id: uuid.UUID | None = None
    payment_run_sun: str | None = Field(default=None, max_length=10)
    originating_sort_code: str | None = Field(default=None, max_length=20)
    originating_account_number: str | None = Field(default=None, max_length=30)
    over_receipt_tolerance_percent: Decimal | None = Field(default=None, ge=0)
    over_receipt_tolerance_quantity: Decimal | None = Field(default=None, ge=0)
    invoice_price_tolerance_percent: Decimal | None = Field(default=None, ge=0)
    sales_leadtime_days: int | None = Field(default=None, ge=0)


class PeriodReopenRequest(BaseModel):
    """Reopen a closed period; the reason is required and audited."""

    reason: str = Field(min_length=1, max_length=255)


class PeriodCloseRequest(BaseModel):
    """Close a period (body accepted for symmetry; today is server-side)."""


class FiscalYearCloseRequest(BaseModel):
    """Run the user-initiated year-end close."""


# ---------------------------------------------------------------------------
# VAT codes and rates
# ---------------------------------------------------------------------------


class VatRateOut(BaseModel):
    """An effective-dated VAT rate."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    rate_pct: Decimal
    valid_from: date | None
    valid_to: date | None


class VatCodeOut(BaseModel):
    """A VAT code with its rates."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    category: str
    applies_to: VatAppliesTo
    output_account_id: uuid.UUID | None
    input_account_id: uuid.UUID | None
    is_active: bool
    rates: list[VatRateOut]


class VatCodeCreateRequest(BaseModel):
    """Create a VAT code; rates are added afterwards."""

    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=100)
    category: VatCategory
    applies_to: VatAppliesTo = "BOTH"
    output_account_id: uuid.UUID | None = None
    input_account_id: uuid.UUID | None = None
    is_active: bool = True


class VatCodeUpdateRequest(BaseModel):
    """Change editable VAT-code fields; ``code`` may only repeat the current code."""

    code: str | None = Field(default=None, min_length=1, max_length=20)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    category: VatCategory | None = None
    applies_to: VatAppliesTo | None = None
    output_account_id: uuid.UUID | None = None
    input_account_id: uuid.UUID | None = None
    is_active: bool | None = None


class VatRateCreateRequest(BaseModel):
    """Add an effective-dated rate to a VAT code."""

    rate_pct: Decimal = Field(ge=0, decimal_places=4)
    valid_from: date | None = None
    valid_to: date | None = None


# ---------------------------------------------------------------------------
# Journal templates and recurring journals (feature 06B)
# ---------------------------------------------------------------------------


class TemplateLineDimensionOut(BaseModel):
    """One accounting dimension carried on a template/schedule/run line (06D)."""

    model_config = ConfigDict(from_attributes=True)

    dimension_id: uuid.UUID
    dimension_code: str
    value_id: uuid.UUID
    value_code: str


class TemplateLineOut(BaseModel):
    """A template, schedule or run line as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    line_number: int
    account_id: uuid.UUID
    account_code: str
    account_name: str
    description: str | None
    debit: Decimal
    credit: Decimal
    dimensions: list[TemplateLineDimensionOut] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _resolve_dimensions(cls, data: Any) -> Any:
        """Map an ORM line's resolved ``dimension_entries`` onto ``dimensions``.

        The JSONB column is also called ``dimensions`` but carries ids only,
        so the codes resolved through the model property (mirroring
        ``account_code``/``account_name``) must win. Dict inputs (already
        serialised shapes) pass through unchanged.
        """

        if isinstance(data, (Mapping, cls)):
            return data
        entries = getattr(data, "dimension_entries", None)
        if entries is None:
            return data
        return {
            "id": data.id,
            "line_number": data.line_number,
            "account_id": data.account_id,
            "account_code": data.account_code,
            "account_name": data.account_name,
            "description": data.description,
            "debit": data.debit,
            "credit": data.credit,
            "dimensions": entries,
        }


class JournalTemplateOut(BaseModel):
    """A journal template with its lines; it has no accounting effect."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    description: str | None
    is_active: bool
    lines: list[TemplateLineOut]


class JournalTemplateCreateRequest(BaseModel):
    """Create a reusable template line set (R2R-55)."""

    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    lines: list[JournalLineRequest] = Field(min_length=1)


class JournalTemplateUpdateRequest(BaseModel):
    """Change template fields; supplied lines replace the set wholesale."""

    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None
    lines: list[JournalLineRequest] | None = Field(default=None, min_length=1)


class RecurringJournalOut(BaseModel):
    """A recurring schedule with its snapshot lines."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    template_id: uuid.UUID | None
    frequency: RecurringFrequency
    posting_day: int
    start_date: date
    end_date: date | None
    next_run_date: date | None
    reversal_day: int
    is_active: bool
    lines: list[TemplateLineOut]


class RecurringJournalCreateRequest(BaseModel):
    """Create a schedule from inline lines or a template snapshot."""

    name: str = Field(min_length=1, max_length=100)
    template_id: uuid.UUID | None = None
    frequency: RecurringFrequency
    posting_day: int = Field(ge=1, le=31)
    start_date: date
    end_date: date | None = None
    reversal_day: int = Field(default=1, ge=1, le=31)
    lines: list[JournalLineRequest] | None = None


class RecurringJournalUpdateRequest(BaseModel):
    """Change schedule fields; template lines are re-snapshotted on save."""

    name: str | None = Field(default=None, min_length=1, max_length=100)
    template_id: uuid.UUID | None = None
    frequency: RecurringFrequency | None = None
    posting_day: int | None = Field(default=None, ge=1, le=31)
    start_date: date | None = None
    end_date: date | None = None
    reversal_day: int | None = Field(default=None, ge=1, le=31)
    is_active: bool | None = None
    lines: list[JournalLineRequest] | None = None


class RecurringJournalRunOut(BaseModel):
    """One due occurrence: a suggestion, a posted run or a skipped run."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    recurring_journal_id: uuid.UUID
    recurring_name: str | None = None
    due_date: date
    status: RecurringRunStatus
    journal_entry_id: uuid.UUID | None
    journal_number: str | None = None
    is_overdue: bool = False
    skip_reason: str | None
    lines: list[TemplateLineOut]


class RecurringJournalRunUpdateRequest(BaseModel):
    """Replace the lines of a still-suggested run (R2R-56)."""

    lines: list[JournalLineRequest] = Field(min_length=1)


class RecurringJournalRunSkipRequest(BaseModel):
    """Skip a suggested run; the reason is required and audited."""

    reason: str = Field(min_length=1, max_length=255)


class RecurringJournalRunPostRequest(BaseModel):
    """Post a suggested run; the journal dates are resolved server-side."""


class ScheduledReversalOut(BaseModel):
    """The automatic reversal planned for one original journal (R2R-58)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    original_journal_id: uuid.UUID
    original_journal_number: str | None = None
    run_id: uuid.UUID | None
    due_date: date
    status: ScheduledReversalStatus
    posted_journal_id: uuid.UUID | None
    posted_journal_number: str | None = None
    exception_reason: str | None = None
    cancelled_reason: str | None = None


class ScheduledReversalCancelRequest(BaseModel):
    """Cancel a scheduled or exception reversal with a reason."""

    reason: str = Field(min_length=1, max_length=255)
