import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";

/**
 * Hand-written client for feature 10 (goods receipts). Types mirror
 * `backend/app/domains/purchasing/receiving/schemas.py` exactly: every
 * money and quantity crosses the API boundary as a decimal string, never
 * a float. Writes use `apiMutationWithMeta` (auto Idempotency-Key plus
 * the response ETag). There is deliberately no update/delete shape: a
 * posted receipt is immutable; corrections go through reverse (P2P-15).
 * The reverse command accepts an empty body only — no reason is stored.
 */

export type ManualDiscrepancyType = "CONDITION" | "WRONG_ITEM";

export interface GoodsReceiptLineRequest {
  purchase_order_line_id: string;
  quantity: string;
  location_id?: string;
  unit_cost?: string;
  lot_number?: string;
  expiry_date?: string;
  serial_number?: string;
  discrepancy_type?: ManualDiscrepancyType;
  discrepancy_notes?: string;
  evidence_reference?: string;
}

export interface GoodsReceiptCreateInput {
  purchase_order_id: string;
  receipt_date?: string;
  reference?: string;
  lines: GoodsReceiptLineRequest[];
}

export interface GoodsReceiptLineOut {
  id: string;
  line_number: number;
  purchase_order_line_id: string;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  uom_id: string;
  uom_code: string;
  quantity: string;
  unit_cost: string;
  line_net_amount: string;
  ordered_quantity: string;
  quantity_received_before: string;
  quantity_received_after: string;
  is_stock_line: boolean;
  location_id: string | null;
  lot_id: string | null;
  lot_number: string | null;
  expiry_date: string | null;
  serial_number: string | null;
  stock_document_line_id: string | null;
}

export interface GoodsReceiptChargeOut {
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
  source_fulfilment_type: string | null;
  source_fulfilment_id: string | null;
  is_overridden: boolean;
  effective_amount: string;
  vat_amount: string;
  gross_amount: string;
}

export interface ReceivingDiscrepancyOut {
  id: string;
  goods_receipt_id: string;
  goods_receipt_number: string | null;
  goods_receipt_status: number | null;
  goods_receipt_line_id: string | null;
  purchase_order_id: string;
  purchase_order_number: string | null;
  purchase_order_line_id: string | null;
  product_id: string | null;
  discrepancy_type: string;
  status: string;
  ordered_quantity: string | null;
  received_quantity: string | null;
  quantity_variance: string | null;
  expected_unit_cost: string | null;
  recorded_unit_cost: string | null;
  notes: string;
  evidence_reference: string | null;
  recorded_by: string;
  created_at: string;
}

export interface GoodsReceiptOut {
  id: string;
  document_type: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  currency_code: string;
  purchase_order_id: string;
  purchase_order_number: string | null;
  supplier_id: string | null;
  warehouse_id: string | null;
  receipt_date: string;
  reference: string | null;
  stock_document_id: string | null;
  journal_entry_id: string | null;
  reversal_stock_document_id: string | null;
  reversal_journal_entry_id: string | null;
  reversed_by: string | null;
  reversed_at: string | null;
  total_quantity: string;
  receipt_net_total: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: GoodsReceiptLineOut[];
  charges: GoodsReceiptChargeOut[];
  discrepancies: ReceivingDiscrepancyOut[];
}

export interface GoodsReceiptListOut {
  id: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  purchase_order_id: string;
  purchase_order_number: string | null;
  supplier_id: string | null;
  warehouse_id: string | null;
  receipt_date: string;
  reference: string | null;
  stock_document_id: string | null;
  journal_entry_id: string | null;
  total_quantity: string;
  receipt_net_total: string;
  created_at: string;
  updated_at: string;
}

export interface GoodsReceiptPageOut {
  data: GoodsReceiptListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface ReceivingDiscrepancyPageOut {
  data: ReceivingDiscrepancyOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface GoodsReceiptListParams {
  page?: number;
  pageSize?: number;
  purchaseOrderId?: string;
  status?: number;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ReceivingDiscrepancyListParams {
  page?: number;
  pageSize?: number;
  status?: string;
  discrepancyType?: string;
  purchaseOrderId?: string;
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

export function listGoodsReceipts(
  params: GoodsReceiptListParams = {},
  signal?: AbortSignal,
): Promise<GoodsReceiptPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    purchase_order_id: params.purchaseOrderId,
    status: params.status,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<GoodsReceiptPageOut>(`${BASE}/goods-receipts${query}`, {
    signal,
  });
}

export function getGoodsReceipt(
  goodsReceiptId: string,
  signal?: AbortSignal,
): Promise<ApiResult<GoodsReceiptOut>> {
  return apiRequestWithMeta<GoodsReceiptOut>(
    `${BASE}/goods-receipts/${goodsReceiptId}`,
    { signal },
  );
}

export function createGoodsReceipt(
  input: GoodsReceiptCreateInput,
): Promise<ApiResult<GoodsReceiptOut>> {
  return apiMutationWithMeta<GoodsReceiptOut>(`${BASE}/goods-receipts`, {
    method: "POST",
    body: input,
  });
}

/** Reverse a posted receipt. The API accepts an empty body (no reason). */
export function reverseGoodsReceipt(
  goodsReceiptId: string,
): Promise<ApiResult<GoodsReceiptOut>> {
  return apiMutationWithMeta<GoodsReceiptOut>(
    `${BASE}/goods-receipts/${goodsReceiptId}/reverse`,
    { method: "POST", body: {} },
  );
}

export function listReceivingDiscrepancies(
  params: ReceivingDiscrepancyListParams = {},
  signal?: AbortSignal,
): Promise<ReceivingDiscrepancyPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    discrepancy_type: params.discrepancyType,
    purchase_order_id: params.purchaseOrderId,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<ReceivingDiscrepancyPageOut>(
    `${BASE}/receiving-discrepancies${query}`,
    { signal },
  );
}
