import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  acknowledgeSalesOrder,
  cancelSalesOrder,
  closeShortSalesOrder,
  copySalesOrder,
  createSalesOrder,
  enterSalesOrder,
  getSalesOrder,
  listSalesOrders,
  planSalesOrder,
  setCustomerCreditHold,
  updateSalesOrder,
  updateSalesOrderBillingAddress,
  type SalesOrderAcknowledgeOut,
  type SalesOrderCreateInput,
  type SalesOrderListParams,
  type SalesOrderOut,
  type SalesOrderUpdateInput,
} from "./api";

export const salesKeys = {
  list: (params: SalesOrderListParams) =>
    ["sales", "sales-orders", params] as const,
  detail: (salesOrderId: string) =>
    ["sales", "sales-order", salesOrderId] as const,
};

export function salesOrdersQueryOptions(params: SalesOrderListParams = {}) {
  return queryOptions({
    queryKey: salesKeys.list(params),
    queryFn: ({ signal }) => listSalesOrders(params, signal),
  });
}

export function salesOrderQueryOptions(salesOrderId: string) {
  return queryOptions({
    queryKey: salesKeys.detail(salesOrderId),
    queryFn: ({ signal }) => getSalesOrder(salesOrderId, signal),
    enabled: Boolean(salesOrderId),
  });
}

function invalidateSales(
  queryClient: QueryClient,
  salesOrderId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-orders"] });
  if (salesOrderId) {
    void queryClient.invalidateQueries({
      queryKey: salesKeys.detail(salesOrderId),
    });
  }
}

function etagFor<T extends { version: number }>(result: ApiResult<T>): string {
  return result.etag ?? `"${result.data.version}"`;
}

export async function createSalesOrderAndInvalidate(
  queryClient: QueryClient,
  input: SalesOrderCreateInput,
): Promise<ApiResult<SalesOrderOut>> {
  const created = await createSalesOrder(input);
  queryClient.setQueryData(salesKeys.detail(created.data.id), created);
  invalidateSales(queryClient, created.data.id);
  return created;
}

export async function updateSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
  input: SalesOrderUpdateInput,
  etag: string,
): Promise<ApiResult<SalesOrderOut>> {
  const updated = await updateSalesOrder(salesOrderId, input, etag);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), updated);
  invalidateSales(queryClient, salesOrderId);
  return updated;
}

export async function copySalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  const copied = await copySalesOrder(salesOrderId);
  queryClient.setQueryData(salesKeys.detail(copied.data.id), copied);
  invalidateSales(queryClient, copied.data.id);
  return copied;
}

export async function updateBillingAddressAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  const updated = await updateSalesOrderBillingAddress(salesOrderId);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), updated);
  invalidateSales(queryClient, salesOrderId);
  return updated;
}

export async function enterSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  const entered = await enterSalesOrder(salesOrderId);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), entered);
  invalidateSales(queryClient, salesOrderId);
  return entered;
}

export async function planSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<ApiResult<SalesOrderOut>> {
  const planned = await planSalesOrder(salesOrderId);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), planned);
  invalidateSales(queryClient, salesOrderId);
  return planned;
}

export async function acknowledgeSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
  creditOverrideReason?: string,
): Promise<ApiResult<SalesOrderAcknowledgeOut>> {
  const acknowledged = await acknowledgeSalesOrder(
    salesOrderId,
    creditOverrideReason,
  );
  queryClient.setQueryData(salesKeys.detail(salesOrderId), acknowledged);
  invalidateSales(queryClient, salesOrderId);
  return acknowledged;
}

export async function cancelSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
  reason: string,
): Promise<ApiResult<SalesOrderOut>> {
  const cancelled = await cancelSalesOrder(salesOrderId, reason);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), cancelled);
  invalidateSales(queryClient, salesOrderId);
  return cancelled;
}

export async function closeShortSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
  reason: string,
): Promise<ApiResult<SalesOrderOut>> {
  const closed = await closeShortSalesOrder(salesOrderId, reason);
  queryClient.setQueryData(salesKeys.detail(salesOrderId), closed);
  invalidateSales(queryClient, salesOrderId);
  return closed;
}

export async function setCustomerCreditHoldAndInvalidate(
  queryClient: QueryClient,
  customerId: string,
  hold: boolean,
  reason: string,
): Promise<ApiResult<import("@/features/partners/api").CustomerOut>> {
  const updated = await setCustomerCreditHold(customerId, hold, reason);
  queryClient.setQueryData(["partners", "customer", customerId], updated);
  void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
  void queryClient.invalidateQueries({ queryKey: ["partners", "customer"] });
  return updated;
}

export { etagFor };
