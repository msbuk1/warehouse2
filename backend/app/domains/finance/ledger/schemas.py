"""Pydantic request/response models for ledger endpoints (feature 06).

Shapes match ``frontend/src/features/ledger/api.ts`` exactly: money crosses
the boundary as decimal strings (Pydantic serialises ``Decimal`` as a JSON
string), journal lines carry the account code/name snapshot, fiscal years
embed their periods and VAT codes embed their rates.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.domains.finance.ledger.models import ACCOUNT_TYPES, VAT_CATEGORIES

AccountType = Literal["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]
JournalStatus = Literal["POSTED", "REVERSED"]
PeriodStatus = Literal["OPEN", "CLOSED"]
FiscalYearStatus = Literal["OPEN", "CLOSED"]
VatCategory = Literal["standard", "reduced", "zero", "exempt", "outside-scope"]
VatAppliesTo = Literal["SALES", "PURCHASE", "BOTH"]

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


# ---------------------------------------------------------------------------
# Journals
# ---------------------------------------------------------------------------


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
    created_at: datetime
    lines: list[JournalLineOut]


class JournalLineRequest(BaseModel):
    """One line of a manual journal posting."""

    account_id: uuid.UUID
    debit: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    credit: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    description: str | None = Field(default=None, max_length=255)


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


class AccountingSettingsUpdateRequest(BaseModel):
    """Change the fiscal-year start month and/or the AP cutoff window."""

    fiscal_year_start_month: int | None = Field(default=None, ge=1, le=12)
    ap_cutoff_days: int | None = Field(default=None, ge=0)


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
