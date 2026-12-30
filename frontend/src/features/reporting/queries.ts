import {
  keepPreviousData,
  queryOptions,
} from "@tanstack/react-query";

import {
  getAgedPayables,
  getAgedReceivables,
  getBalanceSheet,
  getDashboard,
  getDormantStock,
  getInventoryValuation,
  getBudgetVariance,
  getProfitLoss,
  getPurchaseAnalysis,
  getPurchaseOrderStatus,
  getReportExport,
  getSalesAnalysis,
  getSalesOrderFulfilment,
  getStockPosition,
  getSupplierPerformance,
  getTrialBalance,
  getVatReturn,
  type AgedParams,
  type BalanceSheetParams,
  type BudgetVarianceParams,
  type DormantStockParams,
  type InventoryValuationParams,
  type ProfitLossParams,
  type PurchaseAnalysisParams,
  type PurchaseOrderStatusParams,
  type SalesAnalysisParams,
  type SalesOrderFulfilmentParams,
  type StockPositionParams,
  type SupplierPerformanceParams,
  type TrialBalanceParams,
  type VatReturnParams,
} from "./api";

export const reportingKeys = {
  trialBalance: (params: TrialBalanceParams) =>
    ["reporting", "trial-balance", params] as const,
  profitLoss: (params: ProfitLossParams) =>
    ["reporting", "profit-loss", params] as const,
  budgetVariance: (params: BudgetVarianceParams) =>
    ["reporting", "budget-vs-actual", params] as const,
  balanceSheet: (params: BalanceSheetParams) =>
    ["reporting", "balance-sheet", params] as const,
  agedReceivables: (params: AgedParams) =>
    ["reporting", "aged-receivables", params] as const,
  agedPayables: (params: AgedParams) =>
    ["reporting", "aged-payables", params] as const,
  vatReturn: (params: VatReturnParams) =>
    ["reporting", "vat-return", params] as const,
  inventoryValuation: (params: InventoryValuationParams) =>
    ["reporting", "inventory-valuation", params] as const,
  stockPosition: (params: StockPositionParams) =>
    ["reporting", "stock-position", params] as const,
  dormantStock: (params: DormantStockParams) =>
    ["reporting", "dormant-stock", params] as const,
  purchaseOrderStatus: (params: PurchaseOrderStatusParams) =>
    ["reporting", "purchase-order-status", params] as const,
  salesOrderFulfilment: (params: SalesOrderFulfilmentParams) =>
    ["reporting", "sales-order-fulfilment", params] as const,
  supplierPerformance: (params: SupplierPerformanceParams) =>
    ["reporting", "supplier-performance", params] as const,
  salesAnalysis: (params: SalesAnalysisParams) =>
    ["reporting", "sales-analysis", params] as const,
  purchaseAnalysis: (params: PurchaseAnalysisParams) =>
    ["reporting", "purchase-analysis", params] as const,
  dashboard: () => ["reporting", "dashboard"] as const,
  exportStatus: (exportId: string) =>
    ["reporting", "export", exportId] as const,
};

export function trialBalanceQueryOptions(params: TrialBalanceParams) {
  return queryOptions({
    queryKey: reportingKeys.trialBalance(params),
    queryFn: ({ signal }) => getTrialBalance(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function profitLossQueryOptions(params: ProfitLossParams) {
  return queryOptions({
    queryKey: reportingKeys.profitLoss(params),
    queryFn: ({ signal }) => getProfitLoss(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function budgetVarianceQueryOptions(params: BudgetVarianceParams) {
  return queryOptions({
    queryKey: reportingKeys.budgetVariance(params),
    queryFn: ({ signal }) => getBudgetVariance(params, signal),
    placeholderData: keepPreviousData,
    // A budget can be activated or changed just before the report is opened.
    refetchOnMount: "always",
  });
}

export function balanceSheetQueryOptions(params: BalanceSheetParams) {
  return queryOptions({
    queryKey: reportingKeys.balanceSheet(params),
    queryFn: ({ signal }) => getBalanceSheet(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function agedReceivablesQueryOptions(params: AgedParams) {
  return queryOptions({
    queryKey: reportingKeys.agedReceivables(params),
    queryFn: ({ signal }) => getAgedReceivables(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function agedPayablesQueryOptions(params: AgedParams) {
  return queryOptions({
    queryKey: reportingKeys.agedPayables(params),
    queryFn: ({ signal }) => getAgedPayables(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function vatReturnQueryOptions(params: VatReturnParams) {
  return queryOptions({
    queryKey: reportingKeys.vatReturn(params),
    queryFn: ({ signal }) => getVatReturn(params, signal),
  });
}

export function inventoryValuationQueryOptions(params: InventoryValuationParams) {
  return queryOptions({
    queryKey: reportingKeys.inventoryValuation(params),
    queryFn: ({ signal }) => getInventoryValuation(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function stockPositionQueryOptions(params: StockPositionParams) {
  return queryOptions({
    queryKey: reportingKeys.stockPosition(params),
    queryFn: ({ signal }) => getStockPosition(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function dormantStockQueryOptions(params: DormantStockParams) {
  return queryOptions({
    queryKey: reportingKeys.dormantStock(params),
    queryFn: ({ signal }) => getDormantStock(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function purchaseOrderStatusQueryOptions(params: PurchaseOrderStatusParams) {
  return queryOptions({
    queryKey: reportingKeys.purchaseOrderStatus(params),
    queryFn: ({ signal }) => getPurchaseOrderStatus(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function salesOrderFulfilmentQueryOptions(params: SalesOrderFulfilmentParams) {
  return queryOptions({
    queryKey: reportingKeys.salesOrderFulfilment(params),
    queryFn: ({ signal }) => getSalesOrderFulfilment(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function supplierPerformanceQueryOptions(params: SupplierPerformanceParams) {
  return queryOptions({
    queryKey: reportingKeys.supplierPerformance(params),
    queryFn: ({ signal }) => getSupplierPerformance(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function salesAnalysisQueryOptions(params: SalesAnalysisParams) {
  return queryOptions({
    queryKey: reportingKeys.salesAnalysis(params),
    queryFn: ({ signal }) => getSalesAnalysis(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function purchaseAnalysisQueryOptions(params: PurchaseAnalysisParams) {
  return queryOptions({
    queryKey: reportingKeys.purchaseAnalysis(params),
    queryFn: ({ signal }) => getPurchaseAnalysis(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function dashboardQueryOptions() {
  return queryOptions({
    queryKey: reportingKeys.dashboard(),
    queryFn: ({ signal }) => getDashboard(signal),
    staleTime: 30_000,
  });
}

/**
 * Poll while the job is queued/running; stop on any terminal status.
 * The interval restarts only from the latest query state, so a finished
 * or failed export never keeps polling.
 */
export function reportExportStatusQueryOptions(exportId: string) {
  return queryOptions({
    queryKey: reportingKeys.exportStatus(exportId),
    queryFn: ({ signal }) => getReportExport(exportId, signal),
    enabled: Boolean(exportId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "QUEUED" || status === "RUNNING" ? 1000 : false;
    },
  });
}
