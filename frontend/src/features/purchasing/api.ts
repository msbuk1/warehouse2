import type { IncotermValues } from "@/features/partners/api";
import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  ApiError,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 09 (purchase orders). Types mirror
 * `backend/app/domains/purchasing/orders/schemas.py` exactly: every money
 * and quantity crosses the API boundary as a decimal string, never a
 * float. Writes use `apiMutationWithMeta` (auto Idempotency-Key plus the
 * ETag for optimistic concurrency); PATCH sends the loaded ETag as
 * If-Match. The CSV export is read-only (view permission, no
 * Idempotency-Key) and returns a blob, so it uses fetch directly like
 * the attachments downloads.
 */

/** Where a line's price came from (SIT-04). */
export type PurchasePriceSource = "TYPED" | "SUPPLIER_ITEM" | "LAST_PURCHASE";

export interface PurchaseOrderLineRequest {
  id?: string | null;
  product_id: string;
  quantity: string;
  /** Only a typed price: null finds it, and leaving it out keeps the saved one. */
  unit_cost?: string | null;
  discount_percent?: string;
  expected_date?: string | null;
  vat_code_id?: string | null;
  dimensions?: Record<string, string> | null;
}

export interface PurchaseOrderChargeRequest {
  charge_definition_id: string;
  override_amount?: string | null;
  override_reason?: string | null;
  is_overridden?: boolean | null;
}

/** Leaving the delivery terms out keeps them, or takes the supplier's. */
export interface PurchaseOrderCreateInput extends Partial<IncotermValues> {
  initial_status: 10 | 20;
  supplier_id?: string | null;
  warehouse_id?: string | null;
  order_date?: string | null;
  payment_term_id?: string | null;
  reference?: string | null;
  lines?: PurchaseOrderLineRequest[];
  charges?: PurchaseOrderChargeRequest[];
}

/** Leaving the delivery terms out keeps them, or takes the supplier's. */
export interface PurchaseOrderUpdateInput extends Partial<IncotermValues> {
  supplier_id?: string | null;
  warehouse_id?: string | null;
  order_date?: string | null;
  payment_term_id?: string | null;
  reference?: string | null;
  lines?: PurchaseOrderLineRequest[] | null;
  charges?: PurchaseOrderChargeRequest[] | null;
}

export interface PurchaseOrderExportInput {
  ids?: string[] | null;
  status?: number | null;
  supplier_id?: string | null;
  warehouse_id?: string | null;
  search?: string | null;
  date_from?: string | null;
  date_to?: string | null;
}

/** Its delivery terms are set only when they differ from the order's. */
export interface PurchaseOrderLineOut extends IncotermValues {
  id: string;
  line_number: number;
  product_id: string;
  product_sku: string;
  product_description: string;
  product_type_code: string;
  uom_id: string;
  uom_code: string;
  gross_weight_kg: string;
  unit_volume_m3: string;
  quantity: string;
  unit_cost: string;
  /** Null on lines saved before the source was recorded. */
  price_source: PurchasePriceSource | null;
  /** What the supplier item said when the line was saved (SIT-05). */
  supplier_part_number: string | null;
  discount_percent: string;
  expected_date: string | null;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  net_amount: string;
  vat_amount: string;
  gross_amount: string;
  quantity_received: string;
  quantity_closed: string;
  /** Feature 11: cumulative quantity invoiced against this line. */
  quantity_invoiced: string;
  closed_by: string | null;
  closed_at: string | null;
  close_reason: string | null;
  dimensions: Record<string, unknown> | Array<Record<string, unknown>> | null;
  source_document_type: string | null;
  source_document_id: string | null;
  source_line_id: string | null;
}

export interface PurchaseOrderChargeOut {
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
  override_amount: string | null;
  override_reason: string | null;
  override_by: string | null;
  override_at: string | null;
  is_overridden: boolean;
  effective_amount: string;
  vat_amount: string;
  gross_amount: string;
}

export interface PurchaseOrderOut extends IncotermValues {
  /** Copied from the warehouse when it was chosen (SIT-05). */
  goods_in_instructions: string | null;
  id: string;
  document_type: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  currency_code: string;
  supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  supplier_address_line1: string | null;
  supplier_address_line2: string | null;
  supplier_city: string | null;
  supplier_county: string | null;
  supplier_postcode: string | null;
  supplier_country_code: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  order_date: string;
  payment_term_id: string | null;
  payment_term_code: string | null;
  reference: string | null;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  received_pct: string;
  earliest_expected_date: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  closed_by: string | null;
  closed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: PurchaseOrderLineOut[];
  charges: PurchaseOrderChargeOut[];
}

export interface PurchaseOrderListOut {
  id: string;
  document_number: string;
  status: number;
  status_label: string;
  version: number;
  supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  order_date: string;
  payment_term_id: string | null;
  reference: string | null;
  line_net_total: string;
  line_vat_total: string;
  charge_net_total: string;
  charge_vat_total: string;
  grand_total: string;
  received_pct: string;
  earliest_expected_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderSummaryOut {
  open_po_count: number;
  open_warehouse_count: number;
  value_on_order: string;
  late_count: number;
  received_this_month_total: string;
  received_this_month_count: number;
}

export interface PurchaseOrderPageOut {
  data: PurchaseOrderListOut[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
  summary: PurchaseOrderSummaryOut;
}

export interface PurchaseOrderListParams {
  page?: number;
  pageSize?: number;
  status?: number;
  supplierId?: string;
  warehouseId?: string;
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

export function listPurchaseOrders(
  params: PurchaseOrderListParams = {},
  signal?: AbortSignal,
): Promise<PurchaseOrderPageOut> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status,
    supplier_id: params.supplierId,
    warehouse_id: params.warehouseId,
    search: params.search,
    date_from: params.dateFrom,
    date_to: params.dateTo,
  });
  return apiRequest<PurchaseOrderPageOut>(
    `${BASE}/purchase-orders${query}`,
    { signal },
  );
}

export function getPurchaseOrder(
  purchaseOrderId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiRequestWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}`,
    { signal },
  );
}

export function createPurchaseOrder(
  input: PurchaseOrderCreateInput,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(`${BASE}/purchase-orders`, {
    method: "POST",
    body: input,
  });
}

export function updatePurchaseOrder(
  purchaseOrderId: string,
  input: PurchaseOrderUpdateInput,
  etag: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

function command(
  purchaseOrderId: string,
  action: "enter" | "plan" | "confirm",
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}/${action}`,
    { method: "POST", body: {} },
  );
}

/** Copy: POST with no body; the server returns a new draft (201). */
export function copyPurchaseOrder(
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}/copy`,
    { method: "POST", body: {} },
  );
}

export function enterPurchaseOrder(
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return command(purchaseOrderId, "enter");
}

export function planPurchaseOrder(
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return command(purchaseOrderId, "plan");
}

export function confirmPurchaseOrder(
  purchaseOrderId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return command(purchaseOrderId, "confirm");
}

export function cancelPurchaseOrder(
  purchaseOrderId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}/cancel`,
    { method: "POST", body: { reason } },
  );
}

/** Feature 10 screens: close every open line short (30/40 only). */
export function closeShortPurchaseOrder(
  purchaseOrderId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}/close-short`,
    { method: "POST", body: { reason } },
  );
}

/** Feature 10 screens: close one line's open remainder short (30/40 only). */
export function closeShortPurchaseOrderLine(
  purchaseOrderId: string,
  lineId: string,
  reason: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/purchase-orders/${purchaseOrderId}/lines/${lineId}/close-short`,
    { method: "POST", body: { reason } },
  );
}

/**
 * CSV export (ids win over filters server-side). Read-only, so no
 * Idempotency-Key; the shared client always parses JSON, so this fetch
 * mirrors the attachments download helper instead.
 */
export async function exportPurchaseOrders(
  input: PurchaseOrderExportInput,
): Promise<Blob> {
  const response = await fetch(`${BASE}/purchase-orders/export`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "text/csv",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    let message = response.statusText || t("purchasing.the-export-failed", "The export failed.");
    let code = `http_${response.status}`;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload.error?.message) {
        message = payload.error.message;
        code = payload.error.code ?? code;
      }
    } catch {
      // Non-JSON error body: keep the status text.
    }
    throw new ApiError(response.status, code, message);
  }
  return response.blob();
}

export interface PurchasePricePreviewInput {
  supplier_id: string;
  product_ids: string[];
  purchase_order_id?: string | null;
  warehouse_id?: string | null;
  /** Lead times count from this date. */
  order_date?: string | null;
}

export interface PurchasePricePreviewOut extends IncotermValues {
  product_id: string;
  unit_cost: string | null;
  price_source: PurchasePriceSource | null;
  source_order_number: string | null;
  source_order_date: string | null;
  supplier_part_number: string | null;
  moq: string | null;
  order_multiple: string | null;
  expected_date: string | null;
}

const PREVIEW_MAX_PRODUCTS = 100;

/** Asks what lines for these products from this supplier would take on save. */
export async function previewPurchasePrices(
  input: PurchasePricePreviewInput,
  signal?: AbortSignal,
): Promise<PurchasePricePreviewOut[]> {
  const pages: Promise<PurchasePricePreviewOut[]>[] = [];
  for (let start = 0; start < input.product_ids.length; start += PREVIEW_MAX_PRODUCTS) {
    pages.push(
      apiRequest<PurchasePricePreviewOut[]>("/api/v1/purchase-pricing/preview", {
        method: "POST",
        body: {
          ...input,
          product_ids: input.product_ids.slice(start, start + PREVIEW_MAX_PRODUCTS),
        },
        signal,
      }),
    );
  }
  return (await Promise.all(pages)).flat();
}
