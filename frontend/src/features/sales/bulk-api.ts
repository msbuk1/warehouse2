import type { QueryClient } from "@tanstack/react-query";

import { apiMutation } from "@/lib/api/client";

/**
 * Hand-written client for feature 30 (bulk sales-chain actions). Every route
 * takes an id list, runs each document through its normal command and returns
 * a per-row result so partial success is explicit. Writes use apiMutation,
 * which supplies the Idempotency-Key header.
 */

export type BulkActionOutcome = "SUCCEEDED" | "FAILED" | "SKIPPED";

export interface BulkActionResultRow {
  id: string;
  document_number: string | null;
  outcome: BulkActionOutcome;
  message: string | null;
  created_document_numbers: string[];
}

export interface BulkActionOut {
  results: BulkActionResultRow[];
  succeeded: number;
  failed: number;
  skipped: number;
}

export interface BulkDispatchInput {
  shipment_ids: string[];
  dispatch_date: string | null;
  carrier: string | null;
  tracking_number: string | null;
}

export interface BulkCreateInvoicesInput {
  shipment_ids: string[];
  document_date: string | null;
}

const SALES_ORDERS_BULK = "/api/v1/sales-orders/bulk";
const SHIPMENTS_BULK = "/api/v1/shipments/bulk";

export function bulkAcknowledgeSalesOrders(
  salesOrderIds: string[],
): Promise<BulkActionOut> {
  return apiMutation<BulkActionOut>(`${SALES_ORDERS_BULK}/acknowledge`, {
    method: "POST",
    body: { sales_order_ids: salesOrderIds },
  });
}

export function bulkAllocateSalesOrders(
  salesOrderIds: string[],
): Promise<BulkActionOut> {
  return apiMutation<BulkActionOut>(`${SALES_ORDERS_BULK}/allocate`, {
    method: "POST",
    body: { sales_order_ids: salesOrderIds },
  });
}

export function bulkCreateShipmentsForSalesOrders(
  salesOrderIds: string[],
): Promise<BulkActionOut> {
  return apiMutation<BulkActionOut>(`${SALES_ORDERS_BULK}/create-shipments`, {
    method: "POST",
    body: { sales_order_ids: salesOrderIds },
  });
}

export function bulkDispatchShipments(
  input: BulkDispatchInput,
): Promise<BulkActionOut> {
  return apiMutation<BulkActionOut>(`${SHIPMENTS_BULK}/dispatch`, {
    method: "POST",
    body: {
      shipment_ids: input.shipment_ids,
      dispatch_date: input.dispatch_date || null,
      carrier: input.carrier?.trim() ? input.carrier.trim() : null,
      tracking_number: input.tracking_number?.trim()
        ? input.tracking_number.trim()
        : null,
    },
  });
}

export function bulkCreateInvoicesForShipments(
  input: BulkCreateInvoicesInput,
): Promise<BulkActionOut> {
  return apiMutation<BulkActionOut>(`${SHIPMENTS_BULK}/create-invoices`, {
    method: "POST",
    body: {
      shipment_ids: input.shipment_ids,
      document_date: input.document_date || null,
    },
  });
}

/** Refresh every list/detail surface a bulk sales-chain action can change. */
export function invalidateAfterSalesBulkAction(
  queryClient: QueryClient,
): void {
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-orders"] });
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-order"] });
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "allocations"] });
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "shipments"] });
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "shipment"] });
  void queryClient.invalidateQueries({
    queryKey: ["sales-invoicing", "sales-invoices"],
  });
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "ar-aging"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-balances"] });
}
