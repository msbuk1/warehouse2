import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  getLotRecord,
  getLotReconciliation,
  getLotTrace,
  getSerialRecord,
  getStockDocument,
  getValuation,
  listBalances,
  listLots,
  listStockLog,
  postAdjustment,
  postMovement,
  postTransfer,
  reverseStockDocument,
  updateLotStatus,
  type BalanceListParams,
  type LotListParams,
  type LotStatus,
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
  lots: (params: LotListParams) => ["inventory", "lots", params] as const,
  lot: (lotId: string) => ["inventory", "lot", lotId] as const,
  lotTrace: (lotId: string) => ["inventory", "lot-trace", lotId] as const,
  serial: (serial: string, productId: string) =>
    ["inventory", "serial", serial, productId] as const,
  reconciliation: (productId: string, warehouseId: string) =>
    ["inventory", "lot-reconciliation", productId, warehouseId] as const,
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

export function lotsQueryOptions(params: LotListParams = {}) {
  return queryOptions({
    queryKey: inventoryKeys.lots(params),
    queryFn: ({ signal }) => listLots(params, signal),
  });
}

export function lotQueryOptions(lotId: string) {
  return queryOptions({
    queryKey: inventoryKeys.lot(lotId),
    queryFn: ({ signal }) => getLotRecord(lotId, signal),
    enabled: Boolean(lotId),
  });
}

export function lotTraceQueryOptions(lotId: string) {
  return queryOptions({
    queryKey: inventoryKeys.lotTrace(lotId),
    queryFn: ({ signal }) => getLotTrace(lotId, signal),
    enabled: Boolean(lotId),
  });
}

export function serialQueryOptions(serial: string, productId = "") {
  return queryOptions({
    queryKey: inventoryKeys.serial(serial, productId),
    queryFn: ({ signal }) =>
      getSerialRecord(serial, productId || undefined, signal),
    enabled: Boolean(serial),
  });
}

export function lotReconciliationQueryOptions(
  productId = "",
  warehouseId = "",
) {
  return queryOptions({
    queryKey: inventoryKeys.reconciliation(productId, warehouseId),
    queryFn: ({ signal }) =>
      getLotReconciliation(
        {
          productId: productId || undefined,
          warehouseId: warehouseId || undefined,
        },
        signal,
      ),
  });
}

export async function updateLotStatusAndInvalidate(
  queryClient: QueryClient,
  lotId: string,
  status: LotStatus,
  etag: string | null,
) {
  const updated = await updateLotStatus(lotId, status, etag);
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lots"] });
  void queryClient.invalidateQueries({
    queryKey: inventoryKeys.lot(lotId),
    exact: true,
  });
  void queryClient.invalidateQueries({
    queryKey: inventoryKeys.lotTrace(lotId),
    exact: true,
  });
  return updated;
}

function invalidateStock(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-balances"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-valuation"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-log"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-document"] });
  // Movements move lot balances too (DEC-06): refresh lot screens as well.
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lots"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lot"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lot-trace"] });
  void queryClient.invalidateQueries({
    queryKey: ["inventory", "lot-reconciliation"],
  });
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
