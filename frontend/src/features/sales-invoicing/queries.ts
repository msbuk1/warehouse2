import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  createCreditNote,
  createSalesInvoice,
  createSalesReturn,
  createWriteOff,
  getAging,
  getSalesInvoice,
  getSalesReturn,
  issueReturnCredit,
  listSalesInvoices,
  listSalesReturns,
  listWriteOffs,
  recordReturnReceipt,
  reverseWriteOff,
  voidSalesInvoice,
  type CreditNoteCreateInput,
  type SalesInvoiceCreateInput,
  type SalesInvoiceListParams,
  type SalesInvoiceOut,
  type SalesInvoiceVoidInput,
  type SalesReturnCreateInput,
  type SalesReturnListParams,
  type SalesReturnOut,
  type SalesReturnReceiptInput,
  type WriteOffAllocationOut,
  type WriteOffCreateInput,
  type WriteOffReverseInput,
} from "./api";

export const invoicingKeys = {
  invoices: (params: SalesInvoiceListParams) =>
    ["sales-invoicing", "sales-invoices", params] as const,
  invoice: (id: string) => ["sales-invoicing", "sales-invoice", id] as const,
  writeOffs: (invoiceId: string) =>
    ["sales-invoicing", "write-offs", invoiceId] as const,
  returns: (params: SalesReturnListParams) =>
    ["sales-invoicing", "sales-returns", params] as const,
  salesReturn: (id: string) => ["sales-invoicing", "sales-return", id] as const,
  aging: () => ["sales-invoicing", "ar-aging"] as const,
};

export function salesInvoicesQueryOptions(params: SalesInvoiceListParams = {}) {
  return queryOptions({
    queryKey: invoicingKeys.invoices(params),
    queryFn: ({ signal }) => listSalesInvoices(params, signal),
  });
}

export function salesInvoiceQueryOptions(id: string) {
  return queryOptions({
    queryKey: invoicingKeys.invoice(id),
    queryFn: ({ signal }) => getSalesInvoice(id, signal),
    enabled: Boolean(id),
  });
}

export function writeOffsQueryOptions(invoiceId: string, enabled = true) {
  return queryOptions({
    queryKey: invoicingKeys.writeOffs(invoiceId),
    queryFn: ({ signal }) => listWriteOffs(invoiceId, signal),
    enabled: Boolean(invoiceId) && enabled,
    retry: false,
  });
}

export function salesReturnsQueryOptions(params: SalesReturnListParams = {}) {
  return queryOptions({
    queryKey: invoicingKeys.returns(params),
    queryFn: ({ signal }) => listSalesReturns(params, signal),
  });
}

export function salesReturnQueryOptions(id: string) {
  return queryOptions({
    queryKey: invoicingKeys.salesReturn(id),
    queryFn: ({ signal }) => getSalesReturn(id, signal),
    enabled: Boolean(id),
  });
}

export function agingQueryOptions() {
  return queryOptions({
    queryKey: invoicingKeys.aging(),
    queryFn: ({ signal }) => getAging(signal),
  });
}

function invalidateInvoices(queryClient: QueryClient, invoiceId?: string): void {
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "sales-invoices"] });
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "ar-aging"] });
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "write-offs"] });
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-orders"] });
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-order"] });
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "shipment"] });
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "shipments"] });
  if (invoiceId) {
    void queryClient.invalidateQueries({
      queryKey: invoicingKeys.invoice(invoiceId),
    });
  }
}

function invalidateReturns(queryClient: QueryClient, returnId?: string): void {
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "sales-returns"] });
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "sales-invoices"] });
  void queryClient.invalidateQueries({ queryKey: ["sales-invoicing", "ar-aging"] });
  if (returnId) {
    void queryClient.invalidateQueries({
      queryKey: invoicingKeys.salesReturn(returnId),
    });
  }
}

export async function createSalesInvoiceAndInvalidate(
  queryClient: QueryClient,
  input: SalesInvoiceCreateInput,
): Promise<ApiResult<SalesInvoiceOut>> {
  const created = await createSalesInvoice(input);
  queryClient.setQueryData(invoicingKeys.invoice(created.data.id), created);
  invalidateInvoices(queryClient, created.data.id);
  return created;
}

export async function voidSalesInvoiceAndInvalidate(
  queryClient: QueryClient,
  id: string,
  input: SalesInvoiceVoidInput = {},
): Promise<ApiResult<SalesInvoiceOut>> {
  const voided = await voidSalesInvoice(id, input);
  queryClient.setQueryData(invoicingKeys.invoice(id), voided);
  invalidateInvoices(queryClient, id);
  return voided;
}

export async function createCreditNoteAndInvalidate(
  queryClient: QueryClient,
  input: CreditNoteCreateInput,
): Promise<ApiResult<SalesInvoiceOut>> {
  const created = await createCreditNote(input);
  queryClient.setQueryData(invoicingKeys.invoice(created.data.id), created);
  invalidateInvoices(queryClient, created.data.id);
  return created;
}

export async function createWriteOffAndInvalidate(
  queryClient: QueryClient,
  invoiceId: string,
  input: WriteOffCreateInput,
): Promise<ApiResult<WriteOffAllocationOut>> {
  const created = await createWriteOff(invoiceId, input);
  invalidateInvoices(queryClient, invoiceId);
  return created;
}

export async function reverseWriteOffAndInvalidate(
  queryClient: QueryClient,
  allocationId: string,
  invoiceId: string,
  input: WriteOffReverseInput = {},
): Promise<ApiResult<WriteOffAllocationOut>> {
  const reversed = await reverseWriteOff(allocationId, input);
  invalidateInvoices(queryClient, invoiceId);
  return reversed;
}

export async function createSalesReturnAndInvalidate(
  queryClient: QueryClient,
  input: SalesReturnCreateInput,
): Promise<ApiResult<SalesReturnOut>> {
  const created = await createSalesReturn(input);
  queryClient.setQueryData(invoicingKeys.salesReturn(created.data.id), created);
  invalidateReturns(queryClient, created.data.id);
  return created;
}

export async function recordReturnReceiptAndInvalidate(
  queryClient: QueryClient,
  id: string,
  input: SalesReturnReceiptInput,
): Promise<ApiResult<SalesReturnOut>> {
  const done = await recordReturnReceipt(id, input);
  queryClient.setQueryData(invoicingKeys.salesReturn(id), done);
  invalidateReturns(queryClient, id);
  return done;
}

export async function issueReturnCreditAndInvalidate(
  queryClient: QueryClient,
  id: string,
  documentDate?: string | null,
): Promise<ApiResult<SalesReturnOut>> {
  const done = await issueReturnCredit(id, documentDate);
  queryClient.setQueryData(invoicingKeys.salesReturn(id), done);
  invalidateReturns(queryClient, id);
  return done;
}
