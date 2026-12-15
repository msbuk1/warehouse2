"""Pydantic response models for GL financial reports (feature 21, chunk 1).

Each report returns paginated rendered rows plus full-set totals and a
meta block naming the exact parameters used (including labelled
comparative dates and dimension selection). Money crosses the boundary
as decimal strings via ``Decimal`` serialisation.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict

from app.api.deps import PageMeta


class _GlRowBase(BaseModel):
    """Identity/placement fields shared by every GL report row."""

    model_config = ConfigDict(from_attributes=True)

    account_id: uuid.UUID | None
    account_code: str | None
    account_name: str
    account_type: str | None
    row_kind: str  # DETAIL | SUBTOTAL | SECTION_TOTAL | COMPUTED
    section: str | None
    depth: int
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_value_name: str | None
    dimension_bucket_label: str | None


class TrialBalanceRowOut(_GlRowBase):
    """One trial-balance row: rolled-up debit/credit for the account."""

    debit: Decimal
    credit: Decimal


class ProfitLossRowOut(_GlRowBase):
    """One P&L row: normal-side presented amount (comparative optional)."""

    amount: Decimal
    comparative_amount: Decimal | None


class BalanceSheetRowOut(_GlRowBase):
    """One balance-sheet row: normal-side presented amount."""

    amount: Decimal
    comparative_amount: Decimal | None


class TrialBalanceBucketTotalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    total_debit: Decimal
    total_credit: Decimal


class TrialBalanceTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total_debit: Decimal
    total_credit: Decimal
    per_bucket_totals: list[TrialBalanceBucketTotalOut]


class ProfitLossBucketTotalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    income_total: Decimal
    expenses_total: Decimal
    profit_for_period: Decimal
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None


class ProfitLossTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    income_total: Decimal
    expenses_total: Decimal
    profit_for_period: Decimal
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None
    per_bucket_totals: list[ProfitLossBucketTotalOut]


class BalanceSheetBucketTotalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    profit_for_period_to_date: Decimal
    total_equity_including_profit: Decimal
    total_liabilities_and_equity: Decimal
    comparative_total_assets: Decimal | None
    comparative_total_liabilities: Decimal | None
    comparative_total_equity: Decimal | None
    comparative_profit_for_period_to_date: Decimal | None
    comparative_total_equity_including_profit: Decimal | None
    comparative_total_liabilities_and_equity: Decimal | None


class BalanceSheetTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    profit_for_period_to_date: Decimal
    total_equity_including_profit: Decimal
    total_liabilities_and_equity: Decimal
    comparative_total_assets: Decimal | None
    comparative_total_liabilities: Decimal | None
    comparative_total_equity: Decimal | None
    comparative_profit_for_period_to_date: Decimal | None
    comparative_total_equity_including_profit: Decimal | None
    comparative_total_liabilities_and_equity: Decimal | None
    per_bucket_totals: list[BalanceSheetBucketTotalOut]


class _DimensionMetaBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dimension_id: uuid.UUID | None
    dimension_mode: str | None  # group | filter | None (undimensioned)
    dimension_value_id: uuid.UUID | None
    dimension_code: str | None
    dimension_value_code: str | None


class TrialBalanceMetaOut(_DimensionMetaBase):
    report_key: str
    as_at: date
    include_closing: bool
    show_zeros: bool


class ProfitLossMetaOut(_DimensionMetaBase):
    report_key: str
    from_date: date
    to_date: date
    show_comparatives: bool
    comparative_from_date: date | None
    comparative_to_date: date | None
    show_zeros: bool


class BalanceSheetMetaOut(_DimensionMetaBase):
    report_key: str
    as_at: date
    show_comparatives: bool
    comparative_as_at: date | None
    show_zeros: bool


class TrialBalanceOut(BaseModel):
    data: list[TrialBalanceRowOut]
    pagination: PageMeta
    totals: TrialBalanceTotalsOut
    meta: TrialBalanceMetaOut


class ProfitLossOut(BaseModel):
    data: list[ProfitLossRowOut]
    pagination: PageMeta
    totals: ProfitLossTotalsOut
    meta: ProfitLossMetaOut


class BalanceSheetOut(BaseModel):
    data: list[BalanceSheetRowOut]
    pagination: PageMeta
    totals: BalanceSheetTotalsOut
    meta: BalanceSheetMetaOut


__all__ = [
    "BalanceSheetBucketTotalOut",
    "BalanceSheetMetaOut",
    "BalanceSheetOut",
    "BalanceSheetRowOut",
    "BalanceSheetTotalsOut",
    "ProfitLossBucketTotalOut",
    "ProfitLossMetaOut",
    "ProfitLossOut",
    "ProfitLossRowOut",
    "ProfitLossTotalsOut",
    "TrialBalanceBucketTotalOut",
    "TrialBalanceMetaOut",
    "TrialBalanceOut",
    "TrialBalanceRowOut",
    "TrialBalanceTotalsOut",
]
