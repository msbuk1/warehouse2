import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 11 (purchase invoices). Types mirror
 * `backend/app/domains/purchasing/invoices/schemas.py` exactly: every
 * money and quantity crosses the API boundary as a decimal string, never
 * a float. Writes use `apiMutationWithMeta` (auto Idempotency-Key plus
 * the response ETag). A recorded invoice is immutable; corrections go
 * through void with a reversal journal (R2R-23).
 *
 * Note: the backend charge payload does not expose `override_amount` /
 * `override_reason` today (it exposes `is_overridden` and the effective
 * amount), so those two fields are optional here and only rendered when
 * a payload carries them.
 */

export interface PurchaseInvoiceLineRequest {
  purchase_order_line_id: string;
  goods_receipt_line_id?: string | null;
  quantity: string;
  unit_cost: string;
  vat_code_id?: string | null;
}

export interface PurchaseChargeOverrideRequest {
  source_charge_id?: string | null;
  source_receipt_charge_id?: string | null;
  override_amount: string;
  override_reason?: string | null;
}

export interface PurchaseInvoiceCreateInput {
  purchase_order_id: string;
  invoice_reference: string;
  document_date?: string | null;
  lines: PurchaseInvoiceLineRequest[];
  charge_overrides?: PurchaseChargeOverrideRequest[];
}

export interface PurchaseInvoiceVoidInput {
  reason?: string | null;
}

export interface PurchaseInvoiceLineOut {
  id: string;
  line_number: number;
  purchase_order_line_id: string;
  goods_receipt_line_id: string | null;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  is_stock_line: boolean;
  uom_id: string;
  uom_code: string;
  quantity: string;
  unit_cost: string;
  expected_unit_cost: string;
  price_variance_amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string;
  net_amount: string;
  vat_amount: string;
  gross_amount: string;
  match_result: string;
  purchase_expense_account_id: string | null;
}

export interface PurchaseInvoiceChargeOut {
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
  source_purchase_order_charge_id: string | null;
  source_receipt_charge_id: string | null;
  source_fulfilment_type: string | null;
  source_fulfilment_id: string | null;
  is_overridden: boolean;
  effective_amount: string;
  vat_amount: string;
  gross_amount: string;
  /** Not exposed by the current backend payload; rendered only if sent. */
  override_amount?: string | null;
  override_reason?: string | null;
}

export interface PurchaseInvoiceOut {
  id: string;
  document_type: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  currency_code: string;
  purchase_order_id: string;
  purchase_order_number: string | null;
  supplier_id: string;
  warehouse_id: string | null;
  invoice_reference: string;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  match_result: string;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: PurchaseInvoiceLineOut[];
  charges: PurchaseInvoiceChargeOut[];
}

export interface PurchaseInvoiceListOut {
  id: string;
  document_number: string;
  status: string;
  status_label: string;
  version: number;
  purchase_order_id: string;
  purchase_order_number: string | null;
  supplier_id: string;
  warehouse_id: string | null;
  invoice_reference: string;
  document_date: string;
  accounting_date: string;
  is_late: boolean;
  match_result: string;
  grand_total: string;
  journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PurchaseInvoicePageOut {
  data: PurchaseInvoiceListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface PurchaseInvoiceMatchLineOut {
  id: string;
  line_number: number;
  purchase_order_line_id: string;
  goods_receipt_line_id: string | null;
  product_id: string;
  product_sku: string;
  is_stock_line: boolean;
  quantity: string;
  unit_cost: string;
  expected_unit_cost: string;
  price_variance_amount: string;
  match_result: string;
}

export interface PurchaseInvoiceMatchOut {
  purchase_invoice_id: string;
  document_number: string;
  status: string;
  match_result: string;
  is_late: boolean | null;
  lines: PurchaseInvoiceMatchLineOut[];
}

export interface PurchaseInvoiceListParams {
  page?: number;
  pageSize?: number;
  purchaseOrderId?: string;
  supplierId?: string;
  status?: string;
  matchResult?: string;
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

export function listPurchaseInvoices(
  params: PurchaseInvoiceListParams = {},
  signal?: AbortSignal,
): Promise<PurchaseInvoicePageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    purchase_order_id: params.purchaseOrderId,
    supplier_id: params.supplierId,
    status: params.status,
    match_result: params.matchResult,
    is_late: params.isLate,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<PurchaseInvoicePageOut>(`${BASE}/purchase-invoices${query}`, {
    signal,
  });
}

export function getPurchaseInvoice(
  purchaseInvoiceId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PurchaseInvoiceOut>> {
  return apiRequestWithMeta<PurchaseInvoiceOut>(
    `${BASE}/purchase-invoices/${purchaseInvoiceId}`,
    { signal },
  );
}

export function getPurchaseInvoiceMatch(
  purchaseInvoiceId: string,
  signal?: AbortSignal,
): Promise<PurchaseInvoiceMatchOut> {
  return apiRequest<PurchaseInvoiceMatchOut>(
    `${BASE}/purchase-invoices/${purchaseInvoiceId}/match`,
    { signal },
  );
}

export function createPurchaseInvoice(
  input: PurchaseInvoiceCreateInput,
): Promise<ApiResult<PurchaseInvoiceOut>> {
  return apiMutationWithMeta<PurchaseInvoiceOut>(`${BASE}/purchase-invoices`, {
    method: "POST",
    body: input,
  });
}

/**
 * Void a recorded invoice. The backend accepts an optional reason
 * (`PurchaseInvoiceVoidRequest.reason`, max 500 chars), audited when given.
 */
export function voidPurchaseInvoice(
  purchaseInvoiceId: string,
  input: PurchaseInvoiceVoidInput = {},
): Promise<ApiResult<PurchaseInvoiceOut>> {
  return apiMutationWithMeta<PurchaseInvoiceOut>(
    `${BASE}/purchase-invoices/${purchaseInvoiceId}/void`,
    { method: "POST", body: input },
  );
}
