import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 17 (sales invoices, credit notes,
 * write-offs, returns, AR aging). Types mirror
 * `backend/app/domains/sales/invoices/schemas.py`: money and quantities
 * cross the API boundary as decimal strings; writes use
 * `apiMutationWithMeta` (auto Idempotency-Key). Issued documents are
 * frozen — corrections are void, credit notes, reversals and write-off
 * reversals. Receipts reuse the shared feature-12 payment client
 * (`frontend/src/features/purchasing/payment-api.ts`, extended for
 * RECEIPT) rather than a second payment write path.
 */

export interface SalesInvoiceLineRequest {
  sales_order_line_id: string;
  quantity: string;
  shipment_line_id?: string | null;
  vat_code_id?: string | null;
}

export interface SalesInvoiceCreateInput {
  sales_order_id: string;
  document_date?: string | null;
  lines: SalesInvoiceLineRequest[];
}

export interface CreditNoteLineRequest {
  sales_invoice_line_id: string;
  quantity: string;
}

export interface CreditNoteCreateInput {
  original_invoice_id: string;
  document_date?: string | null;
  lines: CreditNoteLineRequest[];
}

export interface SalesInvoiceVoidInput {
  reason?: string | null;
}

export interface WriteOffCreateInput {
  amount: string;
  reason_code: string;
  reason_text: string;
  document_date?: string | null;
}

export interface WriteOffReverseInput {
  reason?: string | null;
}

export interface ReturnLineRequest {
  sales_order_line_id: string;
  quantity: string;
  is_stocked: boolean;
  disposition?: string | null;
  sales_invoice_line_id?: string | null;
  shipment_line_id?: string | null;
  location_id?: string | null;
  lot_id?: string | null;
  lot_number?: string | null;
  serial_number?: string | null;
  untraceable_reason?: string | null;
}

export interface SalesReturnCreateInput {
  sales_order_id: string;
  rma_reference: string;
  reason_code: string;
  reason_text?: string | null;
  sales_invoice_id?: string | null;
  lines: ReturnLineRequest[];
}

export interface ReturnReceiptLineRequest {
  sales_return_line_id: string;
  location_id: string;
  lot_id?: string | null;
  lot_number?: string | null;
  serial_number?: string | null;
}

export interface SalesReturnReceiptInput {
  document_date?: string | null;
  lines: ReturnReceiptLineRequest[];
}

export interface SalesInvoiceLineOut {
  id: string;
  line_number: number;
  sales_order_line_id: string;
  original_invoice_line_id: string | null;
  shipment_line_id: string | null;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  is_stock_line: boolean;
  uom_id: string;
  uom_code: string;
  stock_uom_id: string;
  stock_uom_code: string;
  sales_uom_conversion: string;
  quantity: string;
  quantity_stock_uom: string;
  unit_price: string;
  discount_percent: string;
  vat_code_id: string | null;
  vat_rate_pct: string;
  net_amount: string;
  vat_amount: string;
  gross_amount: string;
  revenue_account_id: string | null;
}

export interface SalesInvoiceChargeOut {
  id: string;
  line_number: number;
  charge_definition_id: string | null;
  definition_code: string;
  definition_name: string | null;
  side: string;
  basis: string;
  applies_per: string;
  rate: string;
  basis_quantity: string;
  amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  account_role: string;
  resolved_account_id: string | null;
  determination_rule_id: string | null;
  source_charge_id: string | null;
  source_sales_order_charge_id?: string | null;
  source_shipment_charge_id: string | null;
  source_fulfilment_type: string | null;
  source_fulfilment_id: string | null;
  is_overridden: boolean;
  effective_amount: string;
  vat_amount: string;
  gross_amount: string;
}

export interface SalesInvoiceReceiptAllocationOut {
  id: string;
  source_payment_id: string | null;
  source_document_number: string | null;
  party_credit_id: string | null;
  source_type: string;
  amount: string;
  status: string;
  receipt_amount: string | null;
  receipt_unallocated_amount: string | null;
}

export interface SalesInvoiceOut {
  id: string;
  document_type: string;
  document_number: string;
  invoice_type: string;
  status: string;
  status_label: string;
  version: number;
  currency_code: string;
  sales_order_id: string;
  customer_id: string;
  warehouse_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  shipment_id: string | null;
  shipment_ids: string[];
  original_invoice_id: string | null;
  ar_control_account_id: string;
  document_date: string;
  accounting_date: string;
  due_date: string;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  open_balance: string;
  applied_amount: string;
  unapplied_amount: string;
  party_credit_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: SalesInvoiceLineOut[];
  charges: SalesInvoiceChargeOut[];
  receipt_allocations: SalesInvoiceReceiptAllocationOut[];
}

export interface SalesInvoiceListOut {
  id: string;
  document_type: string;
  document_number: string;
  invoice_type: string;
  status: string;
  status_label: string;
  version: number;
  sales_order_id: string;
  customer_id: string;
  customer_code: string | null;
  customer_name: string | null;
  shipment_id: string | null;
  original_invoice_id: string | null;
  ar_control_account_id: string;
  document_date: string;
  accounting_date: string;
  due_date: string;
  grand_total: string;
  open_balance: string;
  applied_amount: string;
  unapplied_amount: string;
  journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SalesInvoicePageOut {
  data: SalesInvoiceListOut[];
  pagination: { page: number; page_size: number; total: number; pages: number };
}

export interface WriteOffAllocationOut {
  id: string;
  journal_entry_id: string;
  reversal_journal_entry_id: string | null;
  sales_invoice_id: string;
  amount: string;
  reason_code: string;
  reason_text: string;
  status: string;
  write_off_account_id: string | null;
  ar_control_account_id: string | null;
  reversed_by: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SalesReturnLineOut {
  id: string;
  line_number: number;
  sales_order_line_id: string;
  sales_invoice_line_id: string | null;
  shipment_line_id: string | null;
  product_id: string;
  product_sku: string;
  product_type_code: string;
  is_stocked: boolean;
  disposition: string | null;
  quantity: string;
  quantity_stock_uom: string;
  warehouse_id: string | null;
  location_id: string | null;
  lot_id: string | null;
  lot_number: string | null;
  serial_number: string | null;
  untraceable_reason: string | null;
  unit_cost: string | null;
  stock_document_line_id: string | null;
  credited_quantity: string;
}

export interface SalesReturnOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  sales_order_id: string;
  sales_invoice_id: string | null;
  customer_id: string;
  warehouse_id: string | null;
  rma_reference: string;
  reason_code: string;
  reason_text: string | null;
  requires_stock_receipt: boolean;
  is_complete: boolean;
  stock_document_id: string | null;
  stock_journal_entry_id: string | null;
  credit_note_id: string | null;
  received_by: string | null;
  received_at: string | null;
  credited_by: string | null;
  credited_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: SalesReturnLineOut[];
}

export interface SalesReturnListOut {
  id: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  sales_order_id: string;
  sales_invoice_id: string | null;
  customer_id: string;
  rma_reference: string;
  reason_code: string;
  stock_document_id: string | null;
  credit_note_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SalesReturnPageOut {
  data: SalesReturnListOut[];
  pagination: { page: number; page_size: number; total: number; pages: number };
}

export interface AgingOut {
  groups: Array<{
    ar_control_account_id: string;
    ar_control_account_code: string | null;
    total_open: string;
    customers: Array<{
      customer_id: string;
      customer_code: string | null;
      customer_name: string | null;
      total_open: string;
      invoices: Array<{
        invoice_id: string;
        document_number: string;
        status: string;
        due_date: string;
        open_balance: string;
        is_overdue: boolean;
      }>;
    }>;
  }>;
  grand_total_open: string;
}

export interface SalesInvoiceListParams {
  page?: number;
  pageSize?: number;
  salesOrderId?: string;
  customerId?: string;
  status?: string;
  invoiceType?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface SalesReturnListParams {
  page?: number;
  pageSize?: number;
  salesOrderId?: string;
  customerId?: string;
  status?: string;
  search?: string;
}

const BASE = "/api/v1";

function queryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function listSalesInvoices(
  params: SalesInvoiceListParams = {},
  signal?: AbortSignal,
): Promise<SalesInvoicePageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    sales_order_id: params.salesOrderId,
    customer_id: params.customerId,
    status: params.status,
    invoice_type: params.invoiceType,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<SalesInvoicePageOut>(`${BASE}/sales-invoices${query}`, { signal });
}

export function getSalesInvoice(
  id: string,
  signal?: AbortSignal,
): Promise<ApiResult<SalesInvoiceOut>> {
  return apiRequestWithMeta<SalesInvoiceOut>(`${BASE}/sales-invoices/${id}`, { signal });
}

export function createSalesInvoice(
  input: SalesInvoiceCreateInput,
): Promise<ApiResult<SalesInvoiceOut>> {
  return apiMutationWithMeta<SalesInvoiceOut>(`${BASE}/sales-invoices`, {
    method: "POST",
    body: input,
  });
}

export function voidSalesInvoice(
  id: string,
  input: SalesInvoiceVoidInput = {},
): Promise<ApiResult<SalesInvoiceOut>> {
  return apiMutationWithMeta<SalesInvoiceOut>(`${BASE}/sales-invoices/${id}/void`, {
    method: "POST",
    body: input,
  });
}

export function createCreditNote(
  input: CreditNoteCreateInput,
): Promise<ApiResult<SalesInvoiceOut>> {
  return apiMutationWithMeta<SalesInvoiceOut>(`${BASE}/sales-credit-notes`, {
    method: "POST",
    body: input,
  });
}

export function listWriteOffs(
  invoiceId: string,
  signal?: AbortSignal,
): Promise<WriteOffAllocationOut[]> {
  return apiRequest<WriteOffAllocationOut[]>(
    `${BASE}/sales-invoices/${invoiceId}/write-offs`,
    { signal },
  );
}

export function createWriteOff(
  invoiceId: string,
  input: WriteOffCreateInput,
): Promise<ApiResult<WriteOffAllocationOut>> {
  return apiMutationWithMeta<WriteOffAllocationOut>(
    `${BASE}/sales-invoices/${invoiceId}/write-offs`,
    { method: "POST", body: input },
  );
}

export function reverseWriteOff(
  allocationId: string,
  input: WriteOffReverseInput = {},
): Promise<ApiResult<WriteOffAllocationOut>> {
  return apiMutationWithMeta<WriteOffAllocationOut>(
    `${BASE}/write-offs/${allocationId}/reverse`,
    { method: "POST", body: input },
  );
}

export function listSalesReturns(
  params: SalesReturnListParams = {},
  signal?: AbortSignal,
): Promise<SalesReturnPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    sales_order_id: params.salesOrderId,
    customer_id: params.customerId,
    status: params.status,
    search: params.search,
  });
  return apiRequest<SalesReturnPageOut>(`${BASE}/sales-returns${query}`, { signal });
}

export function getSalesReturn(
  id: string,
  signal?: AbortSignal,
): Promise<ApiResult<SalesReturnOut>> {
  return apiRequestWithMeta<SalesReturnOut>(`${BASE}/sales-returns/${id}`, { signal });
}

export function createSalesReturn(
  input: SalesReturnCreateInput,
): Promise<ApiResult<SalesReturnOut>> {
  return apiMutationWithMeta<SalesReturnOut>(`${BASE}/sales-returns`, {
    method: "POST",
    body: input,
  });
}

export function recordReturnReceipt(
  id: string,
  input: SalesReturnReceiptInput,
): Promise<ApiResult<SalesReturnOut>> {
  return apiMutationWithMeta<SalesReturnOut>(`${BASE}/sales-returns/${id}/record-receipt`, {
    method: "POST",
    body: input,
  });
}

export function issueReturnCredit(
  id: string,
  documentDate?: string | null,
): Promise<ApiResult<SalesReturnOut>> {
  return apiMutationWithMeta<SalesReturnOut>(`${BASE}/sales-returns/${id}/issue-credit`, {
    method: "POST",
    body: documentDate ? { document_date: documentDate } : {},
  });
}

export function getAging(signal?: AbortSignal): Promise<AgingOut> {
  return apiRequest<AgingOut>(`${BASE}/sales-invoices/aging`, { signal });
}
