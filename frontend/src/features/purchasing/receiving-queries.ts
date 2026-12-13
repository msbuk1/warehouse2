import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  createGoodsReceipt,
  getGoodsReceipt,
  listGoodsReceipts,
  listReceivingDiscrepancies,
  reverseGoodsReceipt,
  type GoodsReceiptCreateInput,
  type GoodsReceiptListParams,
  type GoodsReceiptOut,
  type ReceivingDiscrepancyListParams,
} from "./receiving-api";

export const receivingKeys = {
  receipts: (params: GoodsReceiptListParams) =>
    ["purchasing", "goods-receipts", params] as const,
  receipt: (goodsReceiptId: string) =>
    ["purchasing", "goods-receipt", goodsReceiptId] as const,
  discrepancies: (params: ReceivingDiscrepancyListParams) =>
    ["purchasing", "receiving-discrepancies", params] as const,
};

export function goodsReceiptsQueryOptions(params: GoodsReceiptListParams = {}) {
  return queryOptions({
    queryKey: receivingKeys.receipts(params),
    queryFn: ({ signal }) => listGoodsReceipts(params, signal),
  });
}

export function goodsReceiptQueryOptions(goodsReceiptId: string) {
  return queryOptions({
    queryKey: receivingKeys.receipt(goodsReceiptId),
    queryFn: ({ signal }) => getGoodsReceipt(goodsReceiptId, signal),
    enabled: Boolean(goodsReceiptId),
  });
}

export function receivingDiscrepanciesQueryOptions(
  params: ReceivingDiscrepancyListParams = {},
) {
  return queryOptions({
    queryKey: receivingKeys.discrepancies(params),
    queryFn: ({ signal }) => listReceivingDiscrepancies(params, signal),
  });
}

function invalidateReceiving(
  queryClient: QueryClient,
  purchaseOrderId?: string,
): void {
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "goods-receipts"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "receiving-discrepancies"],
  });
  // A receipt moves the PO counters/status, so PO reads must refresh too.
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-orders"],
  });
  if (purchaseOrderId) {
    void queryClient.invalidateQueries({
      queryKey: ["purchasing", "purchase-order", purchaseOrderId],
    });
  }
}

export async function createGoodsReceiptAndInvalidate(
  queryClient: QueryClient,
  input: GoodsReceiptCreateInput,
): Promise<ApiResult<GoodsReceiptOut>> {
  const created = await createGoodsReceipt(input);
  queryClient.setQueryData(
    receivingKeys.receipt(created.data.id),
    created,
  );
  invalidateReceiving(queryClient, input.purchase_order_id);
  return created;
}

export async function reverseGoodsReceiptAndInvalidate(
  queryClient: QueryClient,
  goodsReceiptId: string,
): Promise<ApiResult<GoodsReceiptOut>> {
  const reversed = await reverseGoodsReceipt(goodsReceiptId);
  queryClient.setQueryData(
    receivingKeys.receipt(goodsReceiptId),
    reversed,
  );
  invalidateReceiving(queryClient, reversed.data.purchase_order_id);
  return reversed;
}
