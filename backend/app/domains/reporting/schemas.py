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


# ---------------------------------------------------------------------------
# Aged AR/AP + VAT return (feature 21, chunk 2)
# ---------------------------------------------------------------------------


class AgedBucketFields(BaseModel):
    """Bucket sums shared by aged rows, control totals and grand totals."""

    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal


class AgedRowOut(AgedBucketFields):
    model_config = ConfigDict(from_attributes=True)

    control_account_id: uuid.UUID | None
    control_account_code: str | None
    control_account_name: str | None
    party_id: uuid.UUID
    party_code: str | None
    party_name: str | None
    nearest_due_date: date | None
    invoice_count: int


class AgedControlTotalOut(AgedBucketFields):
    model_config = ConfigDict(from_attributes=True)

    control_account_id: uuid.UUID | None
    control_account_code: str | None
    control_account_name: str | None
    invoice_count: int


class BucketTotalsOut(AgedBucketFields):
    model_config = ConfigDict(from_attributes=True)


class ReconciliationControlOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    control_account_id: uuid.UUID
    control_account_code: str | None
    control_account_name: str | None
    aged_total: Decimal
    tb_balance: Decimal
    difference: Decimal
    unapplied_credit: Decimal
    debit_notes: Decimal
    residual_other: Decimal


class ReconciliationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    as_of: date
    tie_claimed: bool
    per_control: list[ReconciliationControlOut]
    grand_aged_total: Decimal
    grand_tb_balance: Decimal
    grand_difference: Decimal
    grand_unapplied_credit: Decimal
    grand_debit_notes: Decimal
    grand_residual_other: Decimal


class AgedMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    as_of: date
    null_due_count: int
    no_control_count: int
    semantics_note: str
    tie_claimed: bool


class AgedReceivablesOut(BaseModel):
    data: list[AgedRowOut]
    pagination: PageMeta
    control_totals: list[AgedControlTotalOut]
    grand_total_buckets: BucketTotalsOut
    reconciliation: ReconciliationOut
    meta: AgedMetaOut


class AgedPayablesOut(BaseModel):
    data: list[AgedRowOut]
    pagination: PageMeta
    control_totals: list[AgedControlTotalOut]
    grand_total_buckets: BucketTotalsOut
    reconciliation: ReconciliationOut
    meta: AgedMetaOut


class VatReturnOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    from_date: date
    to_date: date
    due_date: date
    box1: Decimal
    box2: Decimal
    box3: Decimal
    box4: Decimal
    box5: Decimal
    box6: Decimal
    box7: Decimal
    box8: Decimal
    box9: Decimal
    is_repayment: bool
    box5_label: str
    sales_output_vat: Decimal
    credit_note_output_vat: Decimal
    purchase_input_vat: Decimal
    debit_note_input_vat: Decimal
    box6_net_raw: Decimal
    box7_net_raw: Decimal


__all__ = [
    "AgedControlTotalOut",
    "AgedMetaOut",
    "AgedPayablesOut",
    "AgedReceivablesOut",
    "AgedRowOut",
    "BalanceSheetBucketTotalOut",
    "BalanceSheetMetaOut",
    "BalanceSheetOut",
    "BalanceSheetRowOut",
    "BalanceSheetTotalsOut",
    "BucketTotalsOut",
    "ProfitLossBucketTotalOut",
    "ProfitLossMetaOut",
    "ProfitLossOut",
    "ProfitLossRowOut",
    "ProfitLossTotalsOut",
    "ReconciliationControlOut",
    "ReconciliationOut",
    "TrialBalanceBucketTotalOut",
    "TrialBalanceMetaOut",
    "TrialBalanceOut",
    "TrialBalanceRowOut",
    "TrialBalanceTotalsOut",
    "VatReturnOut",
]
