"""Pydantic response models for GL financial reports (feature 21, chunk 1).

Each report returns paginated rendered rows plus full-set totals and a
meta block naming the exact parameters used (including labelled
comparative dates and dimension selection). Money crosses the boundary
as decimal strings via ``Decimal`` serialisation.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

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
    turnover_total: Decimal = Decimal("0")
    cost_of_sales_total: Decimal = Decimal("0")
    gross_profit: Decimal = Decimal("0")
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None
    comparative_turnover_total: Decimal | None = None
    comparative_cost_of_sales_total: Decimal | None = None
    comparative_gross_profit: Decimal | None = None


class ProfitLossTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    income_total: Decimal
    expenses_total: Decimal
    profit_for_period: Decimal
    turnover_total: Decimal = Decimal("0")
    cost_of_sales_total: Decimal = Decimal("0")
    gross_profit: Decimal = Decimal("0")
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None
    comparative_turnover_total: Decimal | None = None
    comparative_cost_of_sales_total: Decimal | None = None
    comparative_gross_profit: Decimal | None = None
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
    total_current_assets: Decimal = Decimal("0")
    total_fixed_assets: Decimal = Decimal("0")
    total_current_liabilities: Decimal = Decimal("0")
    total_long_term_liabilities: Decimal = Decimal("0")
    comparative_total_current_assets: Decimal | None = None
    comparative_total_fixed_assets: Decimal | None = None
    comparative_total_current_liabilities: Decimal | None = None
    comparative_total_long_term_liabilities: Decimal | None = None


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
    total_current_assets: Decimal = Decimal("0")
    total_fixed_assets: Decimal = Decimal("0")
    total_current_liabilities: Decimal = Decimal("0")
    total_long_term_liabilities: Decimal = Decimal("0")
    comparative_total_current_assets: Decimal | None = None
    comparative_total_fixed_assets: Decimal | None = None
    comparative_total_current_liabilities: Decimal | None = None
    comparative_total_long_term_liabilities: Decimal | None = None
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


class VarianceFiguresOut(BaseModel):
    """Actual against budget; a blank budget is null, not zero (R2R-79/80)."""

    model_config = ConfigDict(from_attributes=True)

    actual: Decimal
    budget: Decimal | None
    variance: Decimal
    variance_percentage: Decimal | None
    outcome: Literal["FAVOURABLE", "ADVERSE"] | None


class BudgetVarianceRowOut(_GlRowBase):
    period: VarianceFiguresOut
    year_to_date: VarianceFiguresOut


class BudgetVarianceTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    period_income: VarianceFiguresOut
    period_expenses: VarianceFiguresOut
    period_profit: VarianceFiguresOut
    year_to_date_income: VarianceFiguresOut
    year_to_date_expenses: VarianceFiguresOut
    year_to_date_profit: VarianceFiguresOut


class BudgetVarianceMetaOut(_DimensionMetaBase):
    report_key: str
    show_zeros: bool
    fiscal_year_id: uuid.UUID
    budget_id: uuid.UUID
    budget_name: str
    budget_version_number: int
    budget_status: str
    period_from: int
    period_to: int
    from_date: date
    to_date: date
    year_start_date: date


class BudgetVarianceOut(BaseModel):
    data: list[BudgetVarianceRowOut]
    pagination: PageMeta
    totals: BudgetVarianceTotalsOut
    meta: BudgetVarianceMetaOut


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


# ---------------------------------------------------------------------------
# Operational reports + dashboard (feature 21, chunk 3)
# ---------------------------------------------------------------------------


class InventoryValuationRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    product_id: uuid.UUID
    product_code: str
    product_name: str
    category_code: str | None
    category_name: str | None
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    qty_on_hand: Decimal
    wac: Decimal
    value: Decimal
    is_negative: bool


class InventoryValuationTotalsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total_value: Decimal
    negative_value_total: Decimal
    positive_value_total: Decimal


class InventoryValuationMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    semantics: str
    as_of: date
    warehouse_id: uuid.UUID | None
    category_code: str | None


class InventoryValuationOut(BaseModel):
    data: list[InventoryValuationRowOut]
    pagination: PageMeta
    totals: InventoryValuationTotalsOut
    meta: InventoryValuationMetaOut


class StockPositionRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    link_id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    warehouse_name: str
    sellable_on_hand: Decimal
    allocated: Decimal
    available: Decimal
    backordered: Decimal
    committed: Decimal
    on_order: Decimal
    inventory_position: Decimal
    projected: Decimal
    effective_reorder_point: Decimal | None
    rop_flags: list[str]
    below_rop: bool


class StockPositionMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    warehouse_id: uuid.UUID | None
    product_id: uuid.UUID | None
    below_rop: bool


class StockPositionOut(BaseModel):
    data: list[StockPositionRowOut]
    pagination: PageMeta
    meta: StockPositionMetaOut


class DormantStockRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    qty_on_hand: Decimal
    wac: Decimal
    value: Decimal
    last_movement_at: datetime | None


class DormantStockMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    days: int
    cutoff: date
    as_of: date
    warehouse_id: uuid.UUID | None


class DormantStockOut(BaseModel):
    data: list[DormantStockRowOut]
    pagination: PageMeta
    meta: DormantStockMetaOut


class PurchaseOrderStatusRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    purchase_order_id: uuid.UUID
    document_number: str
    supplier_id: uuid.UUID | None
    supplier_code: str | None
    supplier_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    order_date: date
    status: int
    status_label: str
    total: Decimal
    received_pct: Decimal
    open_quantity_total: Decimal
    line_count: int


class PurchaseOrderStatusMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    status: int | None
    supplier_id: uuid.UUID | None
    warehouse_id: uuid.UUID | None


class PurchaseOrderStatusOut(BaseModel):
    data: list[PurchaseOrderStatusRowOut]
    pagination: PageMeta
    meta: PurchaseOrderStatusMetaOut


class SalesOrderFulfilmentRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    sales_order_id: uuid.UUID
    document_number: str
    customer_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    status: int
    status_label: str
    line_count: int
    qty_ordered: Decimal
    qty_allocated: Decimal
    qty_fulfilled: Decimal
    qty_open: Decimal
    backordered_qty: Decimal


class SalesOrderFulfilmentMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    status: int | None
    customer_id: uuid.UUID | None
    warehouse_id: uuid.UUID | None


class SalesOrderFulfilmentOut(BaseModel):
    data: list[SalesOrderFulfilmentRowOut]
    pagination: PageMeta
    meta: SalesOrderFulfilmentMetaOut


class SupplierPerformanceRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    supplier_id: uuid.UUID
    supplier_code: str | None
    supplier_name: str | None
    fill_rate: Decimal | None
    ordered_quantity: Decimal
    received_quantity: Decimal
    on_time_rate: Decimal | None
    on_time_receipt_lines: int
    receipt_lines_with_expected_date: int
    price_variance_total: Decimal
    variance_line_count: int
    return_rate: Decimal | None
    returned_quantity: Decimal


class SupplierPerformanceMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    from_date: date | None
    to_date: date | None
    population_current_only: bool
    semantics_note: str


class SupplierPerformanceOut(BaseModel):
    data: list[SupplierPerformanceRowOut]
    pagination: PageMeta
    meta: SupplierPerformanceMetaOut


class SalesAnalysisRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    party_id: uuid.UUID | None
    party_code: str | None
    party_name: str | None
    product_id: uuid.UUID | None
    product_code: str | None
    product_name: str | None
    category_code: str | None
    category_name: str | None
    net_revenue: Decimal
    vat_amount: Decimal
    document_count: int


class PurchaseAnalysisRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    party_id: uuid.UUID | None
    party_code: str | None
    party_name: str | None
    product_id: uuid.UUID | None
    product_code: str | None
    product_name: str | None
    category_code: str | None
    category_name: str | None
    net_amount: Decimal
    vat_amount: Decimal
    document_count: int


class AnalysisMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_key: str
    from_date: date | None
    to_date: date | None
    group_by: str
    semantics_note: str


class SalesAnalysisOut(BaseModel):
    data: list[SalesAnalysisRowOut]
    pagination: PageMeta
    meta: AnalysisMetaOut


class PurchaseAnalysisOut(BaseModel):
    data: list[PurchaseAnalysisRowOut]
    pagination: PageMeta
    meta: AnalysisMetaOut


class CashAtBankAccountOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    bank_account_id: uuid.UUID
    bank_account_name: str
    gl_account_id: uuid.UUID
    gl_account_code: str | None
    gl_account_name: str | None
    balance: Decimal


class CashAtBankOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total: Decimal
    per_account: list[CashAtBankAccountOut]
    note: str


class AgedBucketsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal


class ArOverdueOut(AgedBucketsOut):
    total_overdue: Decimal


class ApDue30dOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    amount: Decimal
    current: Decimal
    days_1_30: Decimal
    null_due_count: int


class StockValuationSummaryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    total: Decimal
    negative_total: Decimal


class StockByCategoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    category_name: str
    value: Decimal


class ReceiptsByWeekOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    week_start: date
    quantity: Decimal


class ReorderWatchRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    warehouse_name: str
    inventory_position: Decimal
    effective_rop: Decimal
    gap: Decimal


class OpenOrdersOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    purchase_orders_open: int
    sales_orders_open: int


class DashboardSectionsOut(BaseModel):
    """Only the sections the actor is entitled to appear (others omitted)."""

    cash_at_bank: CashAtBankOut | None = None
    ar_overdue: ArOverdueOut | None = None
    ap_due_30d: ApDue30dOut | None = None
    aged_summary: AgedBucketsOut | None = None
    stock_valuation: StockValuationSummaryOut | None = None
    stock_by_category: list[StockByCategoryOut] | None = None
    receipts_by_week: list[ReceiptsByWeekOut] | None = None
    reorder_watch: list[ReorderWatchRowOut] | None = None
    open_orders: OpenOrdersOut | None = None


class DashboardMetaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    financial_included: bool
    operational_included: bool
    generated_at: datetime
    as_of: date


class DashboardOut(BaseModel):
    sections: dict[str, Any]
    meta: DashboardMetaOut


# ---------------------------------------------------------------------------
# Asynchronous CSV exports (feature 21, chunk 4)
# ---------------------------------------------------------------------------


class ReportExportColumnOut(BaseModel):
    """One frozen export column (key + label snapshot)."""

    key: str
    label: str


class ReportExportCreate(BaseModel):
    """Create-body for ``POST /reports/exports`` (idempotent)."""

    report_key: str
    params: dict[str, Any] = {}


class ReportExportCreatedOut(BaseModel):
    """202 response for a queued export."""

    export_id: uuid.UUID
    job_id: uuid.UUID
    status: str
    report_key: str
    expires_at: datetime | None


class ReportExportOut(BaseModel):
    """Reporting-owned export status (export fields + job state)."""

    export_id: uuid.UUID
    job_id: uuid.UUID
    report_key: str
    params: dict[str, Any]
    columns: list[ReportExportColumnOut]
    requested_by: str | None
    requested_by_user_id: uuid.UUID | None
    status: str | None
    progress: int | None
    error: str | None
    rows: int | None = None
    sha256: str | None
    byte_size: int | None
    expires_at: datetime | None
    created_at: datetime | None


__all__ = [
    "AgedControlTotalOut",
    "AgedMetaOut",
    "AgedPayablesOut",
    "AgedReceivablesOut",
    "AgedRowOut",
    "AnalysisMetaOut",
    "ApDue30dOut",
    "ArOverdueOut",
    "BalanceSheetBucketTotalOut",
    "BalanceSheetMetaOut",
    "BalanceSheetOut",
    "BalanceSheetRowOut",
    "BalanceSheetTotalsOut",
    "BucketTotalsOut",
    "CashAtBankAccountOut",
    "CashAtBankOut",
    "DashboardMetaOut",
    "DashboardOut",
    "DashboardSectionsOut",
    "DormantStockMetaOut",
    "DormantStockOut",
    "DormantStockRowOut",
    "InventoryValuationMetaOut",
    "InventoryValuationOut",
    "InventoryValuationRowOut",
    "InventoryValuationTotalsOut",
    "OpenOrdersOut",
    "ProfitLossBucketTotalOut",
    "ProfitLossMetaOut",
    "ProfitLossOut",
    "ProfitLossRowOut",
    "ProfitLossTotalsOut",
    "PurchaseAnalysisOut",
    "PurchaseAnalysisRowOut",
    "PurchaseOrderStatusMetaOut",
    "PurchaseOrderStatusOut",
    "PurchaseOrderStatusRowOut",
    "ReceiptsByWeekOut",
    "ReconciliationControlOut",
    "ReconciliationOut",
    "ReorderWatchRowOut",
    "ReportExportColumnOut",
    "ReportExportCreate",
    "ReportExportCreatedOut",
    "ReportExportOut",
    "SalesAnalysisOut",
    "SalesAnalysisRowOut",
    "SalesOrderFulfilmentMetaOut",
    "SalesOrderFulfilmentOut",
    "SalesOrderFulfilmentRowOut",
    "StockByCategoryOut",
    "StockPositionMetaOut",
    "StockPositionOut",
    "StockPositionRowOut",
    "StockValuationSummaryOut",
    "SupplierPerformanceMetaOut",
    "SupplierPerformanceOut",
    "SupplierPerformanceRowOut",
    "TrialBalanceBucketTotalOut",
    "TrialBalanceMetaOut",
    "TrialBalanceOut",
    "TrialBalanceRowOut",
    "TrialBalanceTotalsOut",
    "VatReturnOut",
]
