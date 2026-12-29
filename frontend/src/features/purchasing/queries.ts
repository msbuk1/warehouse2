import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  cancelPurchaseOrder,
  closeShortPurchaseOrder,
  closeShortPurchaseOrderLine,
  confirmPurchaseOrder,
  copyPurchaseOrder,
  createPurchaseOrder,
  enterPurchaseOrder,
  getPurchaseOrder,
  listPurchaseOrders,
  planPurchaseOrder,
  previewPurchasePrices,
  updatePurchaseOrder,
  type PurchaseOrderCreateInput,
  type PurchaseOrderListParams,
  type PurchaseOrderOut,
  type PurchaseOrderUpdateInput,
  type PurchasePricePreviewInput,
} from "./api";
import type { ApiResult } from "@/lib/api/client";

export const purchasingKeys = {
  list: (params: PurchaseOrderListParams) =>
    ["purchasing", "purchase-orders", params] as const,
  detail: (purchaseOrderId: string) =>
    ["purchasing", "purchase-order", purchaseOrderId] as const,
  supplierLines: (input: PurchasePricePreviewInput) =>
    ["purchasing", "supplier-lines", input] as const,
};

export function purchaseOrdersQueryOptions(
  params: PurchaseOrderListParams = {},
) {
  return queryOptions({
    queryKey: purchasingKeys.list(params),
    queryFn: ({ signal }) => listPurchaseOrders(params, signal),
  });
}

export function purchaseOrderQueryOptions(purchaseOrderId: string) {
  return queryOptions({
    queryKey: purchasingKeys.detail(purchaseOrderId),
    queryFn: ({ signal }) => getPurchaseOrder(purchaseOrderId, signal),
    enabled: Boolean(purchaseOrderId),
  });
}

/** What this supplier has agreed for each product: part number, terms, lead time, minimums. */
export function supplierLinesQueryOptions(input: PurchasePricePreviewInput) {
  return queryOptions({
    queryKey: purchasingKeys.supplierLines(input),
    queryFn: ({ signal }) => previewPurchasePrices(input, signal),
    enabled: Boolean(input.supplier_id) && input.product_ids.length > 0,
    // Adding a line must not blank the other lines while the new list loads.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2].supplier_id === input.supplier_id ? previous : undefined,
  });
}

function invalidatePurchasing(
  queryClient: QueryClient,
  purchaseOrderId?: string,
): void {
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-orders"],
  });
  if (purchaseOrderId) {
    void queryClient.invalidateQueries({
      queryKey: purchasingKeys.detail(purchaseOrderId),
    });
  }
}

function etagFor(result: ApiResult<PurchaseOrderOut>): string {
  return result.etag ?? `"${result.data.version}"`;
}

export async function createPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  input: PurchaseOrderCreateInput,
): Promise<ApiResult<PurchaseOrderOut>> {
  const created = await createPurchaseOrder(input);
  queryClient.setQueryData(
    purchasingKeys.detail(created.data.id),
    created,
  );
  invalidatePurchasing(queryClient, created.data.id);
  return created;
}

export async function updatePurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
  input: PurchaseOrderUpdateInput,
  etag: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const updated = await updatePurchaseOrder(purchaseOrderId, input, etag);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), updated);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return updated;
}

export async function copyPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const copied = await copyPurchaseOrder(purchaseOrderId);
  queryClient.setQueryData(purchasingKeys.detail(copied.data.id), copied);
  invalidatePurchasing(queryClient, copied.data.id);
  return copied;
}

export async function enterPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const entered = await enterPurchaseOrder(purchaseOrderId);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), entered);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return entered;
}

export async function planPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const planned = await planPurchaseOrder(purchaseOrderId);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), planned);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return planned;
}

export async function confirmPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const confirmed = await confirmPurchaseOrder(purchaseOrderId);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), confirmed);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return confirmed;
}

export async function cancelPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const cancelled = await cancelPurchaseOrder(purchaseOrderId, reason);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), cancelled);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return cancelled;
}

export async function closeShortPurchaseOrderAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const closed = await closeShortPurchaseOrder(purchaseOrderId, reason);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), closed);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return closed;
}

export async function closeShortPurchaseOrderLineAndInvalidate(
  queryClient: QueryClient,
  purchaseOrderId: string,
  lineId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const closed = await closeShortPurchaseOrderLine(purchaseOrderId, lineId, reason);
  queryClient.setQueryData(purchasingKeys.detail(purchaseOrderId), closed);
  invalidatePurchasing(queryClient, purchaseOrderId);
  return closed;
}

export { etagFor };
