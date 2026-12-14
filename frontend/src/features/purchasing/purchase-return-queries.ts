import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  createPurchaseReturn,
  getPurchaseReturn,
  getSupplierPerformance,
  listPurchaseReturns,
  reversePurchaseReturn,
  type PurchaseReturnCreateInput,
  type PurchaseReturnListParams,
  type PurchaseReturnOut,
  type PurchaseReturnReverseInput,
} from "./purchase-return-api";

export const returnKeys = {
  returns: (params: PurchaseReturnListParams) =>
    ["purchasing", "purchase-returns", params] as const,
  purchaseReturn: (purchaseReturnId: string) =>
    ["purchasing", "purchase-return", purchaseReturnId] as const,
  performance: (supplierId: string) =>
    ["purchasing", "supplier-performance", supplierId] as const,
  performanceCredits: () => ["purchasing", "party-credits"] as const,
};

export function purchaseReturnsQueryOptions(
  params: PurchaseReturnListParams = {},
) {
  return queryOptions({
    queryKey: returnKeys.returns(params),
    queryFn: ({ signal }) => listPurchaseReturns(params, signal),
  });
}

export function purchaseReturnQueryOptions(purchaseReturnId: string) {
  return queryOptions({
    queryKey: returnKeys.purchaseReturn(purchaseReturnId),
    queryFn: ({ signal }) => getPurchaseReturn(purchaseReturnId, signal),
    enabled: Boolean(purchaseReturnId),
  });
}

export function supplierPerformanceQueryOptions(
  supplierId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: returnKeys.performance(supplierId),
    queryFn: ({ signal }) => getSupplierPerformance(supplierId, signal),
    enabled: enabled && Boolean(supplierId),
    retry: false,
  });
}

function invalidateReturns(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-returns"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-return"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "supplier-performance"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoice"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoices"],
  });
}

export async function createPurchaseReturnAndInvalidate(
  queryClient: QueryClient,
  input: PurchaseReturnCreateInput,
): Promise<ApiResult<PurchaseReturnOut>> {
  const created = await createPurchaseReturn(input);
  queryClient.setQueryData(returnKeys.purchaseReturn(created.data.id), created);
  invalidateReturns(queryClient);
  return created;
}

export async function reversePurchaseReturnAndInvalidate(
  queryClient: QueryClient,
  purchaseReturnId: string,
  input: PurchaseReturnReverseInput = {},
): Promise<ApiResult<PurchaseReturnOut>> {
  const reversed = await reversePurchaseReturn(purchaseReturnId, input);
  queryClient.setQueryData(returnKeys.purchaseReturn(purchaseReturnId), reversed);
  invalidateReturns(queryClient);
  return reversed;
}
