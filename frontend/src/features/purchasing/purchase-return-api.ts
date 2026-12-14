import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 12 (purchase returns, debit notes,
 * supplier performance). Types mirror
 * `backend/app/domains/purchasing/returns/schemas.py`: quantities and
 * money cross the API boundary as decimal strings; writes use
 * `apiMutationWithMeta` (auto Idempotency-Key). A posted return is
 * immutable; corrections go through reverse with an optional reason.
 * There is no reason/notes field on create — only `reference` and
 * `document_date` (the schema forbids extra fields).
 */

export interface PurchaseReturnLineRequest {
  goods_receipt_line_id: string;
  purchase_invoice_line_id: string;
  quantity: string;
  location_id?: string | null;
  lot_id?: string | null;
}

export interface PurchaseReturnCreateInput {
  lines: PurchaseReturnLineRequest[];
  document_date?: string | null;
  reference?: string | null;
}

export interface PurchaseReturnReverseInput {
  reason?: string | null;
}

export interface PurchaseReturnLineOut {
  id: string;
  line_number: number;
  goods_receipt_line_id: string;
  purchase_invoice_line_id: string;
  purchase_order_line_id: string;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  uom_id: string;
  uom_code: string;
  quantity: string;
  invoice_unit_cost: string;
  receipt_unit_cost: string;
  net_amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string;
  vat_amount: string;
  gross_amount: string;
  inventory_amount: string;
  price_variance_amount: string;
  location_id: string | null;
  lot_id: string | null;
  lot_number: string | null;
  serial_number: string | null;
}

export interface DebitNoteLineOut {
  id: string;
  line_number: number;
  purchase_return_line_id: string;
  goods_receipt_line_id: string;
  purchase_invoice_line_id: string;
  purchase_invoice_id: string;
  purchase_order_line_id: string;
  product_id: string;
  product_sku: string;
  product_description: string;
  quantity: string;
  invoice_unit_cost: string;
  receipt_unit_cost: string;
  net_amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string;
  vat_amount: string;
  gross_amount: string;
  inventory_amount: string;
  price_variance_amount: string;
}

export interface DebitNoteOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  purchase_return_id: string;
  purchase_invoice_id: string;
  supplier_id: string;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  net_total: string;
  vat_total: string;
  grand_total: string;
  inventory_total: string;
  ppv_total: string;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
  lines: DebitNoteLineOut[];
}

export interface PurchaseReturnOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  currency_code: string;
  purchase_order_id: string;
  purchase_invoice_id: string;
  supplier_id: string;
  warehouse_id: string | null;
  reference: string | null;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  total_quantity: string;
  net_total: string;
  vat_total: string;
  grand_total: string;
  inventory_total: string;
  ppv_total: string;
  stock_document_id: string | null;
  journal_entry_id: string | null;
  reversal_stock_document_id: string | null;
  reversal_journal_entry_id: string | null;
  reversed_by: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: PurchaseReturnLineOut[];
  debit_note: DebitNoteOut | null;
}

export interface PurchaseReturnListOut {
  id: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  purchase_order_id: string;
  purchase_invoice_id: string;
  supplier_id: string;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  total_quantity: string;
  grand_total: string;
  ppv_total: string;
  journal_entry_id: string | null;
  debit_note_id: string | null;
  debit_note_number: string | null;
  created_at: string;
  updated_at: string;
}

export interface PurchaseReturnPageOut {
  data: PurchaseReturnListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface SupplierPerformanceOut {
  supplier_id: string;
  on_time_rate: string | null;
  on_time_receipt_lines: number;
  receipt_lines_with_expected_date: number;
  fill_rate: string | null;
  ordered_quantity: string;
  received_quantity: string;
  price_variance_amount: string;
  invoiced_quantity: string;
  price_variance_lines: number;
  return_rate: string | null;
  returned_quantity: string;
  credit_on_account: string;
}

export interface PurchaseReturnListParams {
  page?: number;
  pageSize?: number;
  purchaseOrderId?: string;
  purchaseInvoiceId?: string;
  supplierId?: string;
  status?: string;
  isLate?: boolean;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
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

export function listPurchaseReturns(
  params: PurchaseReturnListParams = {},
  signal?: AbortSignal,
): Promise<PurchaseReturnPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    purchase_order_id: params.purchaseOrderId,
    purchase_invoice_id: params.purchaseInvoiceId,
    supplier_id: params.supplierId,
    status: params.status,
    is_late: params.isLate,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<PurchaseReturnPageOut>(`${BASE}/purchase-returns${query}`, {
    signal,
  });
}

export function getPurchaseReturn(
  purchaseReturnId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PurchaseReturnOut>> {
  return apiRequestWithMeta<PurchaseReturnOut>(
    `${BASE}/purchase-returns/${purchaseReturnId}`,
    { signal },
  );
}

export function createPurchaseReturn(
  input: PurchaseReturnCreateInput,
): Promise<ApiResult<PurchaseReturnOut>> {
  return apiMutationWithMeta<PurchaseReturnOut>(`${BASE}/purchase-returns`, {
    method: "POST",
    body: input,
  });
}

export function reversePurchaseReturn(
  purchaseReturnId: string,
  input: PurchaseReturnReverseInput = {},
): Promise<ApiResult<PurchaseReturnOut>> {
  return apiMutationWithMeta<PurchaseReturnOut>(
    `${BASE}/purchase-returns/${purchaseReturnId}/reverse`,
    { method: "POST", body: input },
  );
}

export function getSupplierPerformance(
  supplierId: string,
  signal?: AbortSignal,
): Promise<SupplierPerformanceOut> {
  return apiRequest<SupplierPerformanceOut>(
    `${BASE}/suppliers/${supplierId}/performance`,
    { signal },
  );
}
