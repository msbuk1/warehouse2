"""Pydantic request/response models for company bank accounts (feature 13).

A company bank account is not a party's bank details: it is the company's
own account that payments settle through (R2R-30), linked 1:1 to a
cash-at-bank GL account. Default reads expose the account number and sort
code masked (``••••`` plus last four) with ``has_full_details`` false,
unless the caller holds ``accounting:bank:reveal``; the reveal endpoint
returns the full values and is audited. A party's
``default_bank_account_id`` (on the supplier/customer schemas) names the
default company bank account for that party's payments — it is not the
party's own bank_details.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BankAccountCreateRequest(_StrictModel):
    """Create a company bank account linked to a cash-at-bank GL account."""

    name: str = Field(min_length=1, max_length=100)
    gl_account_id: uuid.UUID
    account_number: str | None = Field(default=None, max_length=50)
    sort_code: str | None = Field(default=None, max_length=20)
    currency_code: str = Field(default="GBP", min_length=3, max_length=3)
    opening_balance: Decimal = Field(default=Decimal("0"))
    opening_balance_date: date | None = None
    is_active: bool = True


class BankAccountUpdateRequest(_StrictModel):
    """Change an editable bank-account field; omitted fields are unchanged.

    ``gl_account_id`` is immutable: supplying a different one is rejected.
    ``account_number``/``sort_code``/``opening_balance_date`` supplied as
    explicit null clear the stored value.
    """

    name: str | None = Field(default=None, min_length=1, max_length=100)
    gl_account_id: uuid.UUID | None = None
    account_number: str | None = Field(default=None, max_length=50)
    sort_code: str | None = Field(default=None, max_length=20)
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    opening_balance: Decimal | None = None
    opening_balance_date: date | None = None
    is_active: bool | None = None


class BankAccountOut(BaseModel):
    """A company bank account; account number/sort code masked by default."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    gl_account_id: uuid.UUID
    gl_account_code: str | None = None
    gl_account_name: str | None = None
    account_number: str | None
    sort_code: str | None
    currency_code: str
    opening_balance: Decimal
    opening_balance_date: date | None
    is_active: bool
    has_full_details: bool = False
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Statement import (feature 13 chunk 2, R2R-35)
# ---------------------------------------------------------------------------


class StatementImportErrorOut(BaseModel):
    """One rejected statement row (mirrors the journal-import error shape)."""

    row: int
    column: str
    message: str
    value: str | None = None


class StatementImportOut(BaseModel):
    """Result of one statement import: valid rows commit, the rest are listed."""

    imported: int
    duplicates: int
    rejected: int
    errors: list[StatementImportErrorOut] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Reconciliation (feature 13 chunk 2, R2R-36/37)
# ---------------------------------------------------------------------------

BankChargeKind = Literal["CHARGE", "INTEREST_PAID", "INTEREST_RECEIVED"]


class ReconciliationCreateRequest(_StrictModel):
    """Open a reconciliation session for one bank account as at a date."""

    bank_account_id: uuid.UUID
    as_at_date: date


class ReconciliationOut(BaseModel):
    """One reconciliation session with derived current closing figures."""

    id: uuid.UUID
    bank_account_id: uuid.UUID
    as_at_date: date
    status: str
    version: int
    opening_balance: Decimal
    closing_balance: Decimal | None
    statement_closing_balance: Decimal | None
    difference: Decimal | None
    closing_current: Decimal
    difference_current: Decimal | None
    finalised_at: datetime | None
    finalised_by: str | None
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class BankTransactionLineOut(BaseModel):
    """One bank (statement) transaction with its derived reconciliation state.

    The state is always derived from the live ``reconciliation_match`` row
    (never stored): UNMATCHED has no live match, CHARGE/EXCLUDED mirror the
    match type and MATCHED covers EXACT/FUZZY/MANUAL matches.
    """

    id: uuid.UUID
    bank_account_id: uuid.UUID
    transaction_date: date
    amount: Decimal
    reference: str | None
    external_id: str | None
    statement_balance: Decimal | None
    description: str | None
    import_file_name: str | None
    imported_by: str | None
    imported_at: datetime | None
    state: str
    matched_finalised: bool
    matched_session_id: uuid.UUID | None
    match_id: uuid.UUID | None
    match_type: str | None
    journal_line_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    journal_number: str | None
    amount_diff: Decimal | None
    date_diff: int | None
    reason: str | None
    created_at: datetime
    updated_at: datetime


class ReconciliationDetailOut(ReconciliationOut):
    """One reconciliation session plus every bank line up to its as-at date."""

    lines: list[BankTransactionLineOut] = Field(default_factory=list)


class CandidateOut(BaseModel):
    """One unmatched journal line eligible to match a bank line (R2R-36)."""

    journal_line_id: uuid.UUID
    journal_id: uuid.UUID
    journal_number: str | None
    accounting_date: date
    document_date: date
    debit: Decimal
    credit: Decimal
    signed_amount: Decimal
    description: str | None
    source_type: str | None
    source_id: str | None
    amount_diff: Decimal | None
    date_diff_days: int | None


class SuggestionsOut(BaseModel):
    """Exact then fuzzy candidate tiers for one bank transaction."""

    exact: list[CandidateOut] = Field(default_factory=list)
    fuzzy: list[CandidateOut] = Field(default_factory=list)


class MatchRequest(_StrictModel):
    """Match one bank transaction to one journal line in a session."""

    bank_transaction_id: uuid.UUID
    journal_line_id: uuid.UUID


class UnmatchRequest(_StrictModel):
    """Remove the live match on one bank transaction."""

    bank_transaction_id: uuid.UUID


class UnexcludeRequest(_StrictModel):
    """Remove the EXCLUDED match on one bank transaction."""

    bank_transaction_id: uuid.UUID


class ExcludeRequest(_StrictModel):
    """Exclude one bank transaction from reconciliation, with a reason."""

    bank_transaction_id: uuid.UUID
    reason: str = Field(min_length=1, max_length=500)


class PostChargeRequest(_StrictModel):
    """Post a bank charge/interest journal for one unmatched bank line."""

    kind: BankChargeKind
    account_id: uuid.UUID | None = None
    description: str | None = Field(default=None, max_length=255)


class MatchOut(BaseModel):
    """One live reconciliation match row."""

    id: uuid.UUID
    reconciliation_id: uuid.UUID
    bank_transaction_id: uuid.UUID
    journal_line_id: uuid.UUID | None
    match_type: str
    state: str
    amount_diff: Decimal | None
    date_diff: int | None
    reason: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime


class UnmatchOut(BaseModel):
    """Result of deleting a live match row (the audit log retains history)."""

    bank_transaction_id: uuid.UUID
    deleted_match_id: uuid.UUID
    state: str = "UNMATCHED"


class PostChargeOut(BaseModel):
    """The journal posted for a bank line, the account used and its match."""

    journal_entry_id: uuid.UUID
    journal_number: str | None
    kind: str
    account_id: uuid.UUID
    account_code: str | None
    account_name: str | None
    bank_gl_account_id: uuid.UUID
    match: MatchOut


__all__ = [
    "BankAccountCreateRequest",
    "BankAccountOut",
    "BankAccountUpdateRequest",
    "BankChargeKind",
    "BankTransactionLineOut",
    "CandidateOut",
    "ExcludeRequest",
    "MatchOut",
    "MatchRequest",
    "PostChargeOut",
    "PostChargeRequest",
    "ReconciliationCreateRequest",
    "ReconciliationDetailOut",
    "ReconciliationOut",
    "StatementImportErrorOut",
    "StatementImportOut",
    "SuggestionsOut",
    "UnexcludeRequest",
    "UnmatchOut",
    "UnmatchRequest",
]
