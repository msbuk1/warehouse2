import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  createPurchaseInvoice,
  getPurchaseInvoice,
  getPurchaseInvoiceMatch,
  listPurchaseInvoices,
  voidPurchaseInvoice,
  type PurchaseInvoiceCreateInput,
  type PurchaseInvoiceListParams,
  type PurchaseInvoiceOut,
  type PurchaseInvoiceVoidInput,
} from "./invoice-api";

export const invoiceKeys = {
  invoices: (params: PurchaseInvoiceListParams) =>
    ["purchasing", "purchase-invoices", params] as const,
  invoice: (purchaseInvoiceId: string) =>
    ["purchasing", "purchase-invoice", purchaseInvoiceId] as const,
  match: (purchaseInvoiceId: string) =>
    ["purchasing", "purchase-invoice-match", purchaseInvoiceId] as const,
};

export function purchaseInvoicesQueryOptions(
  params: PurchaseInvoiceListParams = {},
) {
  return queryOptions({
    queryKey: invoiceKeys.invoices(params),
    queryFn: ({ signal }) => listPurchaseInvoices(params, signal),
  });
}

export function purchaseInvoiceQueryOptions(purchaseInvoiceId: string) {
  return queryOptions({
    queryKey: invoiceKeys.invoice(purchaseInvoiceId),
    queryFn: ({ signal }) => getPurchaseInvoice(purchaseInvoiceId, signal),
    enabled: Boolean(purchaseInvoiceId),
  });
}

export function purchaseInvoiceMatchQueryOptions(purchaseInvoiceId: string) {
  return queryOptions({
    queryKey: invoiceKeys.match(purchaseInvoiceId),
    queryFn: ({ signal }) => getPurchaseInvoiceMatch(purchaseInvoiceId, signal),
    enabled: Boolean(purchaseInvoiceId),
    retry: false,
  });
}

function invalidateInvoices(
  queryClient: QueryClient,
  purchaseOrderId?: string,
): void {
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-invoices"],
  });
  // Invoicing moves PO counters (quantity_invoiced), so PO reads refresh too.
  void queryClient.invalidateQueries({
    queryKey: ["purchasing", "purchase-orders"],
  });
  if (purchaseOrderId) {
    void queryClient.invalidateQueries({
      queryKey: ["purchasing", "purchase-order", purchaseOrderId],
    });
  }
}

export async function createPurchaseInvoiceAndInvalidate(
  queryClient: QueryClient,
  input: PurchaseInvoiceCreateInput,
): Promise<ApiResult<PurchaseInvoiceOut>> {
  const created = await createPurchaseInvoice(input);
  queryClient.setQueryData(invoiceKeys.invoice(created.data.id), created);
  invalidateInvoices(queryClient, input.purchase_order_id);
  return created;
}

export async function voidPurchaseInvoiceAndInvalidate(
  queryClient: QueryClient,
  purchaseInvoiceId: string,
  input: PurchaseInvoiceVoidInput = {},
): Promise<ApiResult<PurchaseInvoiceOut>> {
  const voided = await voidPurchaseInvoice(purchaseInvoiceId, input);
  queryClient.setQueryData(invoiceKeys.invoice(purchaseInvoiceId), voided);
  void queryClient.invalidateQueries({
    queryKey: invoiceKeys.match(purchaseInvoiceId),
  });
  invalidateInvoices(queryClient, voided.data.purchase_order_id);
  return voided;
}
