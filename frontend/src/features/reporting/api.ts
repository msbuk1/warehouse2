import {
  apiMutation,
  apiRequest,
  ApiError,
} from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 21 (reporting and dashboard). Types
 * mirror `backend/app/domains/reporting/schemas.py` exactly: every money,
 * quantity, rate and percent value crosses the API boundary as a decimal
 * string, never a float. Reads use `apiRequest`; the export create uses
 * `apiMutation` (auto Idempotency-Key, as the route requires); the export
 * download is a blob fetch mirroring the purchasing CSV export because
 * the shared client always parses JSON.
 */

export interface PageMeta {
  page: number;
  page_size: number;
  total: number;
  pages?: number;
}

const BASE = "/api/v1";
const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

function queryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

// ---------------------------------------------------------------------------
// Financial GL reports
// ---------------------------------------------------------------------------

export interface GlRowBase {
  account_id: string | null;
  account_code: string | null;
  account_name: string;
  account_type: string | null;
  row_kind: string; // DETAIL | SUBTOTAL | SECTION_TOTAL | COMPUTED
  section: string | null;
  depth: number;
  dimension_value_id: string | null;
  dimension_value_code: string | null;
  dimension_value_name: string | null;
  dimension_bucket_label: string | null;
}

export interface TrialBalanceRowOut extends GlRowBase {
  debit: string;
  credit: string;
}

export interface ProfitLossRowOut extends GlRowBase {
  amount: string;
  comparative_amount: string | null;
}

export interface BalanceSheetRowOut extends GlRowBase {
  amount: string;
  comparative_amount: string | null;
}

export interface TrialBalanceBucketTotalOut {
  dimension_value_id: string | null;
  dimension_value_code: string | null;
  dimension_bucket_label: string | null;
  total_debit: string;
  total_credit: string;
}

export interface TrialBalanceTotalsOut {
  total_debit: string;
  total_credit: string;
  per_bucket_totals: TrialBalanceBucketTotalOut[];
}

export interface ProfitLossBucketTotalOut {
  dimension_value_id: string | null;
  dimension_value_code: string | null;
  dimension_bucket_label: string | null;
  income_total: string;
  expenses_total: string;
  profit_for_period: string;
  turnover_total?: string;
  cost_of_sales_total?: string;
  gross_profit?: string;
  comparative_income_total: string | null;
  comparative_expenses_total: string | null;
  comparative_profit_for_period: string | null;
  comparative_turnover_total?: string | null;
  comparative_cost_of_sales_total?: string | null;
  comparative_gross_profit?: string | null;
}

export interface ProfitLossTotalsOut {
  income_total: string;
  expenses_total: string;
  profit_for_period: string;
  turnover_total?: string;
  cost_of_sales_total?: string;
  gross_profit?: string;
  comparative_income_total: string | null;
  comparative_expenses_total: string | null;
  comparative_profit_for_period: string | null;
  comparative_turnover_total?: string | null;
  comparative_cost_of_sales_total?: string | null;
  comparative_gross_profit?: string | null;
  per_bucket_totals: ProfitLossBucketTotalOut[];
}

export interface BalanceSheetBucketTotalOut {
  dimension_value_id: string | null;
  dimension_value_code: string | null;
  dimension_bucket_label: string | null;
  total_assets: string;
  total_liabilities: string;
  total_equity: string;
  profit_for_period_to_date: string;
  total_equity_including_profit: string;
  total_liabilities_and_equity: string;
  comparative_total_assets: string | null;
  comparative_total_liabilities: string | null;
  comparative_total_equity: string | null;
  comparative_profit_for_period_to_date: string | null;
  comparative_total_equity_including_profit: string | null;
  comparative_total_liabilities_and_equity: string | null;
  total_current_assets?: string;
  total_fixed_assets?: string;
  total_current_liabilities?: string;
  total_long_term_liabilities?: string;
  comparative_total_current_assets?: string | null;
  comparative_total_fixed_assets?: string | null;
  comparative_total_current_liabilities?: string | null;
  comparative_total_long_term_liabilities?: string | null;
}

export interface BalanceSheetTotalsOut {
  total_assets: string;
  total_liabilities: string;
  total_equity: string;
  profit_for_period_to_date: string;
  total_equity_including_profit: string;
  total_liabilities_and_equity: string;
  comparative_total_assets: string | null;
  comparative_total_liabilities: string | null;
  comparative_total_equity: string | null;
  comparative_profit_for_period_to_date: string | null;
  comparative_total_equity_including_profit: string | null;
  comparative_total_liabilities_and_equity: string | null;
  total_current_assets?: string;
  total_fixed_assets?: string;
  total_current_liabilities?: string;
  total_long_term_liabilities?: string;
  comparative_total_current_assets?: string | null;
  comparative_total_fixed_assets?: string | null;
  comparative_total_current_liabilities?: string | null;
  comparative_total_long_term_liabilities?: string | null;
  per_bucket_totals: BalanceSheetBucketTotalOut[];
}

export interface DimensionMetaFields {
  dimension_id: string | null;
  dimension_mode: string | null; // group | filter | null
  dimension_value_id: string | null;
  dimension_code: string | null;
  dimension_value_code: string | null;
}

export interface TrialBalanceMetaOut extends DimensionMetaFields {
  report_key: string;
  as_at: string;
  include_closing: boolean;
  show_zeros: boolean;
}

export interface ProfitLossMetaOut extends DimensionMetaFields {
  report_key: string;
  from_date: string;
  to_date: string;
  show_comparatives: boolean;
  comparative_from_date: string | null;
  comparative_to_date: string | null;
  show_zeros: boolean;
}

export interface BalanceSheetMetaOut extends DimensionMetaFields {
  report_key: string;
  as_at: string;
  show_comparatives: boolean;
  comparative_as_at: string | null;
  show_zeros: boolean;
}

export interface TrialBalanceOut {
  data: TrialBalanceRowOut[];
  pagination: PageMeta;
  totals: TrialBalanceTotalsOut;
  meta: TrialBalanceMetaOut;
}

export interface ProfitLossOut {
  data: ProfitLossRowOut[];
  pagination: PageMeta;
  totals: ProfitLossTotalsOut;
  meta: ProfitLossMetaOut;
}

export interface BalanceSheetOut {
  data: BalanceSheetRowOut[];
  pagination: PageMeta;
  totals: BalanceSheetTotalsOut;
  meta: BalanceSheetMetaOut;
}

export type DimensionMode = "group" | "filter";

export interface GlDimensionParams {
  dimensionId?: string;
  dimensionMode?: DimensionMode | "";
  dimensionValueId?: string;
}

export interface TrialBalanceParams extends GlDimensionParams {
  asAt?: string;
  includeClosing?: boolean;
  showZeros?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ProfitLossParams extends GlDimensionParams {
  fromDate?: string;
  toDate?: string;
  showComparatives?: boolean;
  showZeros?: boolean;
  page?: number;
  pageSize?: number;
}

export interface BalanceSheetParams extends GlDimensionParams {
  asAt?: string;
  showComparatives?: boolean;
  showZeros?: boolean;
  page?: number;
  pageSize?: number;
}

function glQuery(params: GlDimensionParams & { page?: number; pageSize?: number }): Record<string, string | number | boolean | undefined> {
  return {
    page: params.page,
    page_size: params.pageSize,
    dimension_id: params.dimensionId || undefined,
    dimension_mode: params.dimensionMode || undefined,
    dimension_value_id: params.dimensionValueId || undefined,
  };
}

export function getTrialBalance(
  params: TrialBalanceParams = {},
  signal?: AbortSignal,
): Promise<TrialBalanceOut> {
  const query = queryString({
    ...glQuery(params),
    as_at: params.asAt || undefined,
    include_closing: params.includeClosing,
    show_zeros: params.showZeros,
  });
  return apiRequest<TrialBalanceOut>(`${BASE}/reports/financial/trial-balance${query}`, { signal });
}

export function getProfitLoss(
  params: ProfitLossParams = {},
  signal?: AbortSignal,
): Promise<ProfitLossOut> {
  const query = queryString({
    ...glQuery(params),
    from_date: params.fromDate || undefined,
    to_date: params.toDate || undefined,
    show_comparatives: params.showComparatives,
    show_zeros: params.showZeros,
  });
  return apiRequest<ProfitLossOut>(`${BASE}/reports/financial/profit-loss${query}`, { signal });
}

export type BudgetVarianceOut = components["schemas"]["BudgetVarianceOut"];
export type BudgetVarianceRowOut = components["schemas"]["BudgetVarianceRowOut"];
export type VarianceFiguresOut = components["schemas"]["VarianceFiguresOut"];

export interface BudgetVarianceParams extends GlDimensionParams {
  fiscalYearId?: string;
  budgetId?: string;
  periodFrom?: string;
  periodTo?: string;
  showZeros?: boolean;
  page?: number;
  pageSize?: number;
}

export function getBudgetVariance(
  params: BudgetVarianceParams = {},
  signal?: AbortSignal,
): Promise<BudgetVarianceOut> {
  const query = queryString({
    ...glQuery(params),
    fiscal_year_id: params.fiscalYearId || undefined,
    budget_id: params.budgetId || undefined,
    period_from: params.periodFrom || undefined,
    period_to: params.periodTo || undefined,
    show_zeros: params.showZeros,
  });
  return apiRequest<BudgetVarianceOut>(`${BASE}/reports/financial/budget-vs-actual${query}`, {
    signal,
  });
}

export function getBalanceSheet(
  params: BalanceSheetParams = {},
  signal?: AbortSignal,
): Promise<BalanceSheetOut> {
  const query = queryString({
    ...glQuery(params),
    as_at: params.asAt || undefined,
    show_comparatives: params.showComparatives,
    show_zeros: params.showZeros,
  });
  return apiRequest<BalanceSheetOut>(`${BASE}/reports/financial/balance-sheet${query}`, { signal });
}

// ---------------------------------------------------------------------------
// Aged AR/AP + VAT return
// ---------------------------------------------------------------------------

export interface AgedBucketFields {
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_91_120: string;
  over_120: string;
  total: string;
}

export interface AgedRowOut extends AgedBucketFields {
  control_account_id: string | null;
  control_account_code: string | null;
  control_account_name: string | null;
  party_id: string;
  party_code: string | null;
  party_name: string | null;
  nearest_due_date: string | null;
  invoice_count: number;
}

export interface AgedControlTotalOut extends AgedBucketFields {
  control_account_id: string | null;
  control_account_code: string | null;
  control_account_name: string | null;
  invoice_count: number;
}

export interface ReconciliationControlOut {
  control_account_id: string;
  control_account_code: string | null;
  control_account_name: string | null;
  aged_total: string;
  tb_balance: string;
  difference: string;
  unapplied_credit: string;
  debit_notes: string;
  residual_other: string;
}

export interface ReconciliationOut {
  as_of: string;
  tie_claimed: boolean;
  per_control: ReconciliationControlOut[];
  grand_aged_total: string;
  grand_tb_balance: string;
  grand_difference: string;
  grand_unapplied_credit: string;
  grand_debit_notes: string;
  grand_residual_other: string;
}

export interface AgedMetaOut {
  report_key: string;
  as_of: string;
  null_due_count: number;
  no_control_count: number;
  semantics_note: string;
  tie_claimed: boolean;
}

export interface AgedReportOut {
  data: AgedRowOut[];
  pagination: PageMeta;
  control_totals: AgedControlTotalOut[];
  grand_total_buckets: AgedBucketFields;
  reconciliation: ReconciliationOut;
  meta: AgedMetaOut;
}

export interface AgedParams {
  asOf?: string;
  page?: number;
  pageSize?: number;
}

export function getAgedReceivables(
  params: AgedParams = {},
  signal?: AbortSignal,
): Promise<AgedReportOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    as_of: params.asOf || undefined,
  });
  return apiRequest<AgedReportOut>(`${BASE}/reports/financial/aged-receivables${query}`, { signal });
}

export function getAgedPayables(
  params: AgedParams = {},
  signal?: AbortSignal,
): Promise<AgedReportOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    as_of: params.asOf || undefined,
  });
  return apiRequest<AgedReportOut>(`${BASE}/reports/financial/aged-payables${query}`, { signal });
}

export interface VatReturnOut {
  from_date: string;
  to_date: string;
  due_date: string;
  box1: string;
  box2: string;
  box3: string;
  box4: string;
  box5: string;
  box6: string;
  box7: string;
  box8: string;
  box9: string;
  is_repayment: boolean;
  box5_label: string;
  sales_output_vat: string;
  credit_note_output_vat: string;
  purchase_input_vat: string;
  debit_note_input_vat: string;
  box6_net_raw: string;
  box7_net_raw: string;
}

export interface VatReturnParams {
  fromDate?: string;
  toDate?: string;
}

/** The VAT route takes `from`/`to` aliases (not `from_date`/`to_date`). */
export function getVatReturn(
  params: VatReturnParams = {},
  signal?: AbortSignal,
): Promise<VatReturnOut> {
  const query = queryString({
    from: params.fromDate || undefined,
    to: params.toDate || undefined,
  });
  return apiRequest<VatReturnOut>(`${BASE}/reports/financial/vat-return${query}`, { signal });
}

// ---------------------------------------------------------------------------
// Operational reports
// ---------------------------------------------------------------------------

export interface InventoryValuationRowOut {
  product_id: string;
  product_code: string;
  product_name: string;
  category_code: string | null;
  category_name: string | null;
  warehouse_id: string;
  warehouse_code: string;
  location_id: string;
  location_code: string;
  location_type: string;
  qty_on_hand: string;
  wac: string;
  value: string;
  is_negative: boolean;
}

export interface InventoryValuationTotalsOut {
  total_value: string;
  negative_value_total: string;
  positive_value_total: string;
}

export interface InventoryValuationMetaOut {
  report_key: string;
  semantics: string;
  as_of: string;
  warehouse_id: string | null;
  category_code: string | null;
}

export interface InventoryValuationOut {
  data: InventoryValuationRowOut[];
  pagination: PageMeta;
  totals: InventoryValuationTotalsOut;
  meta: InventoryValuationMetaOut;
}

export interface StockPositionRowOut {
  link_id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  sellable_on_hand: string;
  allocated: string;
  available: string;
  backordered: string;
  committed: string;
  on_order: string;
  inventory_position: string;
  projected: string;
  effective_reorder_point: string | null;
  rop_flags: string[];
  below_rop: boolean;
}

export interface StockPositionMetaOut {
  report_key: string;
  warehouse_id: string | null;
  product_id: string | null;
  below_rop: boolean;
}

export interface StockPositionOut {
  data: StockPositionRowOut[];
  pagination: PageMeta;
  meta: StockPositionMetaOut;
}

export interface DormantStockRowOut {
  product_id: string;
  product_code: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  location_id: string;
  location_code: string;
  location_type: string;
  qty_on_hand: string;
  wac: string;
  value: string;
  last_movement_at: string | null;
}

export interface DormantStockMetaOut {
  report_key: string;
  days: number;
  cutoff: string;
  as_of: string;
  warehouse_id: string | null;
}

export interface DormantStockOut {
  data: DormantStockRowOut[];
  pagination: PageMeta;
  meta: DormantStockMetaOut;
}

export interface PurchaseOrderStatusRowOut {
  purchase_order_id: string;
  document_number: string;
  supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  order_date: string;
  status: number;
  status_label: string;
  total: string;
  received_pct: string;
  open_quantity_total: string;
  line_count: number;
}

export interface PurchaseOrderStatusMetaOut {
  report_key: string;
  status: number | null;
  supplier_id: string | null;
  warehouse_id: string | null;
}

export interface PurchaseOrderStatusOut {
  data: PurchaseOrderStatusRowOut[];
  pagination: PageMeta;
  meta: PurchaseOrderStatusMetaOut;
}

export interface SalesOrderFulfilmentRowOut {
  sales_order_id: string;
  document_number: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  status: number;
  status_label: string;
  line_count: number;
  qty_ordered: string;
  qty_allocated: string;
  qty_fulfilled: string;
  qty_open: string;
  backordered_qty: string;
}

export interface SalesOrderFulfilmentMetaOut {
  report_key: string;
  status: number | null;
  customer_id: string | null;
  warehouse_id: string | null;
}

export interface SalesOrderFulfilmentOut {
  data: SalesOrderFulfilmentRowOut[];
  pagination: PageMeta;
  meta: SalesOrderFulfilmentMetaOut;
}

export interface SupplierPerformanceRowOut {
  supplier_id: string;
  supplier_code: string | null;
  supplier_name: string | null;
  fill_rate: string | null;
  ordered_quantity: string;
  received_quantity: string;
  on_time_rate: string | null;
  on_time_receipt_lines: number;
  receipt_lines_with_expected_date: number;
  price_variance_total: string;
  variance_line_count: number;
  return_rate: string | null;
  returned_quantity: string;
}

export interface SupplierPerformanceMetaOut {
  report_key: string;
  from_date: string | null;
  to_date: string | null;
  population_current_only: boolean;
  semantics_note: string;
}

export interface SupplierPerformanceOut {
  data: SupplierPerformanceRowOut[];
  pagination: PageMeta;
  meta: SupplierPerformanceMetaOut;
}

export interface SalesAnalysisRowOut {
  party_id: string | null;
  party_code: string | null;
  party_name: string | null;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  category_code: string | null;
  category_name: string | null;
  net_revenue: string;
  vat_amount: string;
  document_count: number;
}

export interface PurchaseAnalysisRowOut {
  party_id: string | null;
  party_code: string | null;
  party_name: string | null;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  category_code: string | null;
  category_name: string | null;
  net_amount: string;
  vat_amount: string;
  document_count: number;
}

export interface AnalysisMetaOut {
  report_key: string;
  from_date: string | null;
  to_date: string | null;
  group_by: string;
  semantics_note: string;
}

export interface SalesAnalysisOut {
  data: SalesAnalysisRowOut[];
  pagination: PageMeta;
  meta: AnalysisMetaOut;
}

export interface PurchaseAnalysisOut {
  data: PurchaseAnalysisRowOut[];
  pagination: PageMeta;
  meta: AnalysisMetaOut;
}

export interface InventoryValuationParams {
  warehouseId?: string;
  categoryCode?: string;
  page?: number;
  pageSize?: number;
}

export interface StockPositionParams {
  warehouseId?: string;
  productId?: string;
  belowRop?: boolean;
  page?: number;
  pageSize?: number;
}

export interface DormantStockParams {
  days?: number;
  warehouseId?: string;
  page?: number;
  pageSize?: number;
}

export interface PurchaseOrderStatusParams {
  status?: number;
  supplierId?: string;
  warehouseId?: string;
  page?: number;
  pageSize?: number;
}

export interface SalesOrderFulfilmentParams {
  status?: number;
  customerId?: string;
  warehouseId?: string;
  page?: number;
  pageSize?: number;
}

export interface SupplierPerformanceParams {
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export type SalesGroupBy = "customer" | "product";
export type PurchaseGroupBy = "supplier" | "product";

export interface SalesAnalysisParams {
  groupBy?: SalesGroupBy;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export interface PurchaseAnalysisParams {
  groupBy?: PurchaseGroupBy;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export function getInventoryValuation(
  params: InventoryValuationParams = {},
  signal?: AbortSignal,
): Promise<InventoryValuationOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    warehouse_id: params.warehouseId || undefined,
    category_code: params.categoryCode || undefined,
  });
  return apiRequest<InventoryValuationOut>(`${BASE}/reports/operational/inventory-valuation${query}`, { signal });
}

export function getStockPosition(
  params: StockPositionParams = {},
  signal?: AbortSignal,
): Promise<StockPositionOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    warehouse_id: params.warehouseId || undefined,
    product_id: params.productId || undefined,
    below_rop: params.belowRop,
  });
  return apiRequest<StockPositionOut>(`${BASE}/reports/operational/stock-position${query}`, { signal });
}

export function getDormantStock(
  params: DormantStockParams = {},
  signal?: AbortSignal,
): Promise<DormantStockOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    days: params.days,
    warehouse_id: params.warehouseId || undefined,
  });
  return apiRequest<DormantStockOut>(`${BASE}/reports/operational/dormant-stock${query}`, { signal });
}

export function getPurchaseOrderStatus(
  params: PurchaseOrderStatusParams = {},
  signal?: AbortSignal,
): Promise<PurchaseOrderStatusOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    supplier_id: params.supplierId || undefined,
    warehouse_id: params.warehouseId || undefined,
  });
  return apiRequest<PurchaseOrderStatusOut>(`${BASE}/reports/operational/purchase-order-status${query}`, { signal });
}

export function getSalesOrderFulfilment(
  params: SalesOrderFulfilmentParams = {},
  signal?: AbortSignal,
): Promise<SalesOrderFulfilmentOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    customer_id: params.customerId || undefined,
    warehouse_id: params.warehouseId || undefined,
  });
  return apiRequest<SalesOrderFulfilmentOut>(`${BASE}/reports/operational/sales-order-fulfilment${query}`, { signal });
}

export function getSupplierPerformance(
  params: SupplierPerformanceParams = {},
  signal?: AbortSignal,
): Promise<SupplierPerformanceOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    from_date: params.fromDate || undefined,
    to_date: params.toDate || undefined,
  });
  return apiRequest<SupplierPerformanceOut>(`${BASE}/reports/operational/supplier-performance${query}`, { signal });
}

export function getSalesAnalysis(
  params: SalesAnalysisParams = {},
  signal?: AbortSignal,
): Promise<SalesAnalysisOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    group_by: params.groupBy,
    from_date: params.fromDate || undefined,
    to_date: params.toDate || undefined,
  });
  return apiRequest<SalesAnalysisOut>(`${BASE}/reports/operational/sales-analysis${query}`, { signal });
}

export function getPurchaseAnalysis(
  params: PurchaseAnalysisParams = {},
  signal?: AbortSignal,
): Promise<PurchaseAnalysisOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    group_by: params.groupBy,
    from_date: params.fromDate || undefined,
    to_date: params.toDate || undefined,
  });
  return apiRequest<PurchaseAnalysisOut>(`${BASE}/reports/operational/purchase-analysis${query}`, { signal });
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export interface CashAtBankAccountOut {
  bank_account_id: string;
  bank_account_name: string;
  gl_account_id: string;
  gl_account_code: string | null;
  gl_account_name: string | null;
  balance: string;
}

export interface CashAtBankOut {
  total: string;
  per_account: CashAtBankAccountOut[];
  note: string;
}

export interface AgedBucketsOut {
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_91_120: string;
  over_120: string;
  total: string;
}

export interface ArOverdueOut extends AgedBucketsOut {
  total_overdue: string;
}

export interface ApDue30dOut {
  amount: string;
  current: string;
  days_1_30: string;
  null_due_count: number;
}

export interface StockValuationSummaryOut {
  total: string;
  negative_total: string;
}

export interface StockByCategoryOut {
  category_name: string;
  value: string;
}

export interface ReceiptsByWeekOut {
  week_start: string;
  quantity: string;
}

export interface ReorderWatchRowOut {
  product_id: string;
  product_code: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  inventory_position: string;
  effective_rop: string;
  gap: string;
}

export interface OpenOrdersOut {
  purchase_orders_open: number;
  sales_orders_open: number;
}

/** Sections the actor is not entitled to are omitted server-side. */
export interface DashboardSectionsOut {
  cash_at_bank?: CashAtBankOut | null;
  ar_overdue?: ArOverdueOut | null;
  ap_due_30d?: ApDue30dOut | null;
  aged_summary?: AgedBucketsOut | null;
  stock_valuation?: StockValuationSummaryOut | null;
  stock_by_category?: StockByCategoryOut[] | null;
  receipts_by_week?: ReceiptsByWeekOut[] | null;
  reorder_watch?: ReorderWatchRowOut[] | null;
  open_orders?: OpenOrdersOut | null;
}

export interface DashboardMetaOut {
  financial_included: boolean;
  operational_included: boolean;
  generated_at: string;
  as_of: string;
}

export interface DashboardOut {
  sections: DashboardSectionsOut;
  meta: DashboardMetaOut;
}

export function getDashboard(signal?: AbortSignal): Promise<DashboardOut> {
  return apiRequest<DashboardOut>(`${BASE}/reports/dashboard`, { signal });
}

// ---------------------------------------------------------------------------
// Asynchronous CSV exports
// ---------------------------------------------------------------------------

export type ReportGroup = "financial" | "operational";

export interface ReportExportCreateInput {
  report_key: string;
  params: Record<string, unknown>;
}

export interface ReportExportCreatedOut {
  export_id: string;
  job_id: string;
  status: string;
  report_key: string;
  expires_at: string | null;
}

export interface ReportExportOut {
  export_id: string;
  job_id: string;
  report_key: string;
  params: Record<string, unknown>;
  columns: { key: string; label: string }[];
  requested_by: string | null;
  requested_by_user_id: string | null;
  status: string | null;
  progress: number | null;
  error: string | null;
  rows: number | null;
  sha256: string | null;
  byte_size: number | null;
  expires_at: string | null;
  created_at: string | null;
}

/** 202 create; `apiMutation` sends the required Idempotency-Key. */
export function createReportExport(
  input: ReportExportCreateInput,
): Promise<ReportExportCreatedOut> {
  return apiMutation<ReportExportCreatedOut>(`${BASE}/reports/exports`, {
    method: "POST",
    body: input,
  });
}

export function getReportExport(
  exportId: string,
  signal?: AbortSignal,
): Promise<ReportExportOut> {
  return apiRequest<ReportExportOut>(`${BASE}/reports/exports/${exportId}`, { signal });
}

export interface ReportExportDownload {
  blob: Blob;
  filename: string;
}

function filenameFromDisposition(
  header: string | null,
  fallback: string,
): string {
  if (!header) {
    return fallback;
  }
  const quoted = /filename="([^"]+)"/.exec(header);
  if (quoted) {
    return quoted[1];
  }
  const plain = /filename=([^;]+)/.exec(header);
  return plain?.[1]?.trim() || fallback;
}

/**
 * Download the finished CSV. Blob fetch (mirrors the purchasing export)
 * because the shared client parses JSON only. ApiError status carries
 * 410 (expired) / 409 (not ready) so callers can word those cases.
 */
export async function downloadReportExport(
  exportId: string,
  fallbackFilename: string,
): Promise<ReportExportDownload> {
  const response = await fetch(`${API_BASE_URL}${BASE}/reports/exports/${exportId}/download`, {
    credentials: "include",
    headers: { Accept: "text/csv" },
  });
  if (!response.ok) {
    let message = response.statusText || t("reporting.the-export-download-failed", "The export download failed.");
    let code = `http_${response.status}`;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload.error?.message) {
        message = payload.error.message;
        code = payload.error.code ?? code;
      }
    } catch {
      // Non-JSON error body: keep the status text.
    }
    throw new ApiError(response.status, code, message);
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(
      response.headers.get("Content-Disposition"),
      fallbackFilename,
    ),
  };
}
