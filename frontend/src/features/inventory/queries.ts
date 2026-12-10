import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  getStockDocument,
  getValuation,
  listBalances,
  listStockLog,
  postAdjustment,
  postMovement,
  postTransfer,
  reverseStockDocument,
  type BalanceListParams,
  type StockAdjustmentInput,
  type StockDocumentOut,
  type StockLogListParams,
  type StockMovementInput,
  type StockTransferInput,
} from "./api";

export const inventoryKeys = {
  balances: (params: BalanceListParams) =>
    ["inventory", "stock-balances", params] as const,
  valuation: (warehouseId: string) =>
    ["inventory", "stock-valuation", warehouseId] as const,
  log: (params: StockLogListParams) =>
    ["inventory", "stock-log", params] as const,
  document: (documentId: string) =>
    ["inventory", "stock-document", documentId] as const,
};

export function balancesQueryOptions(params: BalanceListParams = {}) {
  return queryOptions({
    queryKey: inventoryKeys.balances(params),
    queryFn: ({ signal }) => listBalances(params, signal),
  });
}

export function valuationQueryOptions(warehouseId = "") {
  return queryOptions({
    queryKey: inventoryKeys.valuation(warehouseId),
    queryFn: ({ signal }) =>
      getValuation({ warehouseId: warehouseId || undefined }, signal),
  });
}

export function stockLogQueryOptions(params: StockLogListParams = {}) {
  return queryOptions({
    queryKey: inventoryKeys.log(params),
    queryFn: ({ signal }) => listStockLog(params, signal),
  });
}

export function stockDocumentQueryOptions(documentId: string) {
  return queryOptions({
    queryKey: inventoryKeys.document(documentId),
    queryFn: ({ signal }) => getStockDocument(documentId, signal),
    enabled: Boolean(documentId),
  });
}

function invalidateStock(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-balances"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-valuation"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-log"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-document"] });
}

export async function postMovementAndInvalidate(
  queryClient: QueryClient,
  input: StockMovementInput,
): Promise<StockDocumentOut> {
  const created = await postMovement(input);
  invalidateStock(queryClient);
  return created;
}

export async function postTransferAndInvalidate(
  queryClient: QueryClient,
  input: StockTransferInput,
): Promise<StockDocumentOut> {
  const created = await postTransfer(input);
  invalidateStock(queryClient);
  return created;
}

export async function postAdjustmentAndInvalidate(
  queryClient: QueryClient,
  input: StockAdjustmentInput,
): Promise<StockDocumentOut> {
  const created = await postAdjustment(input);
  invalidateStock(queryClient);
  return created;
}

export async function reverseStockDocumentAndInvalidate(
  queryClient: QueryClient,
  documentId: string,
): Promise<StockDocumentOut> {
  const created = await reverseStockDocument(documentId);
  invalidateStock(queryClient);
  return created;
}
