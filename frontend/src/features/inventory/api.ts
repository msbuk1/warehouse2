import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

/**
 * Hand-written client for feature 07 (stock engine). The generated schema
 * is stale for these endpoints until the coordinator regenerates it, so the
 * fixed contract from `backend/app/domains/inventory/stock/{schemas,
 * routes}.py` is modelled here. Paths are `/api/v1/stock/...`.
 * Quantities and costs cross the API boundary as decimal strings end to
 * end — never floats. `apiMutation` sends an `Idempotency-Key` (a fresh
 * `crypto.randomUUID()` per call, i.e. per submit attempt), as the write
 * routes require.
 */

export type StockMovementType = "IN" | "OUT" | "MOVE";
export type StockLogMovementType = "IN" | "OUT" | "MOVE" | "ADJUST";
export type MovementFormType = StockLogMovementType | "TRANSFER";
export type StockDocumentStatus = "POSTED" | "REVERSED";

export interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface BalanceOut {
  product_id: string;
  sku: string;
  product_name: string;
  warehouse_id: string;
  warehouse_code: string;
  location_id: string;
  location_code: string;
  location_type: string;
  on_hand: string;
  allocated: string;
  available: string;
}

export interface BalanceListParams {
  page?: number;
  pageSize?: number;
  productId?: string;
  warehouseId?: string;
  locationId?: string;
  negativeOnly?: boolean;
}

export interface ValuationRowOut {
  product_id: string;
  sku: string;
  warehouse_id: string;
  warehouse_code: string;
  location_id: string;
  location_code: string;
  location_type: string;
  on_hand: string;
  allocated: string;
  wac: string;
  value: string;
  negative_quantity: boolean;
}

export interface ValuationOut {
  rows: ValuationRowOut[];
  total: string;
}

export interface StockLogOut {
  id: string;
  product_id: string;
  location_id: string;
  lot_id: string | null;
  quantity_delta: string;
  movement_type: StockLogMovementType;
  stock_document_id: string;
  stock_document_line_id: string | null;
  unit_cost: string | null;
  source_type: string | null;
  source_id: string | null;
  created_by: string;
  created_at: string;
}

export interface StockLogListParams {
  page?: number;
  pageSize?: number;
  productId?: string;
  locationId?: string;
  movementType?: StockLogMovementType | "";
  dateFrom?: string;
  dateTo?: string;
}

/** A resolved dimension value attached to a stock document line. */
export interface StockDimensionOut {
  dimension_id: string;
  dimension_code: string;
  dimension_name: string;
  value_id: string;
  value_code: string;
  value_name: string;
}

export interface StockDocumentLineOut {
  id: string;
  line_number: number;
  product_id: string;
  source_location_id: string | null;
  destination_location_id: string | null;
  quantity: string;
  counted_quantity: string | null;
  unit_cost: string | null;
  lot_id: string | null;
  dimensions: StockDimensionOut[];
}

export interface StockDocumentOut {
  id: string;
  document_number: string;
  document_type: StockLogMovementType;
  status: StockDocumentStatus;
  warehouse_id: string;
  source_type: string | null;
  source_id: string | null;
  source_document_number: string | null;
  reason: string | null;
  reverses_id: string | null;
  reversed_by_id: string | null;
  journal_entry_id: string | null;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: StockDocumentLineOut[];
}

export interface StockMovementLineInput {
  product_id: string;
  location_id?: string | null;
  source_location_id?: string | null;
  destination_location_id?: string | null;
  quantity: string;
  unit_cost?: string | null;
  /** Lot pin (feature 08): resolve an existing lot by id or number. */
  lot_id?: string | null;
  lot_number?: string | null;
  expiry_date?: string | null;
  serial_number?: string | null;
  supplier_id?: string | null;
  received_date?: string | null;
}

export interface StockMovementInput {
  movement_type: StockMovementType;
  warehouse_id: string;
  lines: StockMovementLineInput[];
  capacity_override?: boolean;
  /** Audited supervisor override for issuing a blocked lot (P2I-32). */
  lot_override?: boolean;
  lot_override_reason?: string | null;
}

export interface StockTransferInput {
  warehouse_id: string;
  lines: StockMovementLineInput[];
  capacity_override?: boolean;
}

export interface StockAdjustmentLineInput {
  product_id: string;
  location_id: string;
  counted_quantity: string;
}

export interface StockAdjustmentInput {
  warehouse_id: string;
  reason: string;
  lines: StockAdjustmentLineInput[];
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

/** Tolerates either the paginated envelope or a plain array payload. */
function normalizePage<T>(payload: PageEnvelope<T> | T[]): PageEnvelope<T> {
  if (Array.isArray(payload)) {
    return {
      data: payload,
      pagination: {
        page: 1,
        page_size: payload.length > 0 ? payload.length : 20,
        total: payload.length,
        pages: 1,
      },
    };
  }
  return payload;
}

export function listBalances(
  params: BalanceListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<BalanceOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    product_id: params.productId || undefined,
    warehouse_id: params.warehouseId || undefined,
    location_id: params.locationId || undefined,
    negative_only: params.negativeOnly || undefined,
  });
  return apiRequest<PageEnvelope<BalanceOut> | BalanceOut[]>(
    `${BASE}/stock/balances${query}`,
    { signal },
  ).then(normalizePage);
}

export function getValuation(
  params: { warehouseId?: string; asOf?: string } = {},
  signal?: AbortSignal,
): Promise<ValuationOut> {
  const query = queryString({
    warehouse_id: params.warehouseId || undefined,
    as_of: params.asOf || undefined,
  });
  return apiRequest<ValuationOut>(`${BASE}/stock/valuation${query}`, {
    signal,
  });
}

export function listStockLog(
  params: StockLogListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<StockLogOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    product_id: params.productId || undefined,
    location_id: params.locationId || undefined,
    movement_type: params.movementType || undefined,
    from: params.dateFrom || undefined,
    to: params.dateTo || undefined,
  });
  return apiRequest<PageEnvelope<StockLogOut> | StockLogOut[]>(
    `${BASE}/stock/log${query}`,
    { signal },
  ).then(normalizePage);
}

export function getStockDocument(
  documentId: string,
  signal?: AbortSignal,
): Promise<StockDocumentOut> {
  return apiRequest<StockDocumentOut>(
    `${BASE}/stock/documents/${documentId}`,
    { signal },
  );
}

export function postMovement(input: StockMovementInput): Promise<StockDocumentOut> {
  return apiMutation<StockDocumentOut>(`${BASE}/stock/movements`, {
    body: input,
  });
}

export function postTransfer(input: StockTransferInput): Promise<StockDocumentOut> {
  return apiMutation<StockDocumentOut>(`${BASE}/stock/transfers`, {
    body: input,
  });
}

export function postAdjustment(
  input: StockAdjustmentInput,
): Promise<StockDocumentOut> {
  return apiMutation<StockDocumentOut>(`${BASE}/stock/adjustments`, {
    body: input,
  });
}

export function reverseStockDocument(
  documentId: string,
): Promise<StockDocumentOut> {
  return apiMutation<StockDocumentOut>(
    `${BASE}/stock/documents/${documentId}/reverse`,
    { body: {} },
  );
}

// ---------------------------------------------------------------------------
// Lots, serials and traceability (feature 08). Types come from the generated
// schema so they stay in step with `backend/app/domains/inventory/lots/`.
// ---------------------------------------------------------------------------

export type LotStatus = components["schemas"]["LotOut"]["status"];
export type LotRecord = components["schemas"]["LotOut"];
export type LotBalanceRecord = components["schemas"]["LotBalanceOut"];
export type LotDetailRecord = components["schemas"]["LotDetailOut"];
export type LotTraceRecord = components["schemas"]["LotTraceOut"];
export type TraceDocumentRecord = components["schemas"]["TraceDocumentOut"];
export type TraceMovementRecord = components["schemas"]["TraceMovementOut"];
// Feature 13 regen: banking's ReconciliationOut collides with the lots
// schema name, so the generator now namespaces both; use the lots one.
export type ReconciliationRecord =
  components["schemas"]["app__domains__inventory__lots__schemas__ReconciliationOut"];
export type ReconciliationRowRecord =
  components["schemas"]["ReconciliationRowOut"];

export interface LotListParams {
  page?: number;
  pageSize?: number;
  productId?: string;
  status?: LotStatus | "";
}

export function listLots(
  params: LotListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<LotRecord>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    product_id: params.productId || undefined,
    status: params.status || undefined,
  });
  return apiRequest<PageEnvelope<LotRecord> | LotRecord[]>(
    `${BASE}/lots${query}`,
    { signal },
  ).then(normalizePage);
}

/** Lot detail plus its ETag; the version is sent back as If-Match on PATCH. */
export function getLotRecord(
  lotId: string,
  signal?: AbortSignal,
): Promise<ApiResult<LotDetailRecord>> {
  return apiRequestWithMeta<LotDetailRecord>(`${BASE}/lots/${lotId}`, {
    signal,
  });
}

export function getLotTrace(
  lotId: string,
  signal?: AbortSignal,
): Promise<LotTraceRecord> {
  return apiRequest<LotTraceRecord>(`${BASE}/lots/${lotId}/trace`, {
    signal,
  });
}

export function updateLotStatus(
  lotId: string,
  status: LotStatus,
  etag: string | null,
): Promise<ApiResult<LotRecord>> {
  return apiMutationWithMeta<LotRecord>(`${BASE}/lots/${lotId}`, {
    method: "PATCH",
    body: { status },
    headers: etag ? { "If-Match": etag } : undefined,
  });
}

/**
 * Resolve one serialised unit. A 409 (the serial exists for more than one
 * product) carries `details.product_ids`; retry with `productId` set.
 */
export function getSerialRecord(
  serial: string,
  productId?: string,
  signal?: AbortSignal,
): Promise<LotDetailRecord> {
  const query = queryString({ product_id: productId || undefined });
  return apiRequest<LotDetailRecord>(
    `${BASE}/serials/${encodeURIComponent(serial)}${query}`,
    { signal },
  );
}

export function getLotReconciliation(
  params: { productId?: string; warehouseId?: string } = {},
  signal?: AbortSignal,
): Promise<ReconciliationRecord> {
  const query = queryString({
    product_id: params.productId || undefined,
    warehouse_id: params.warehouseId || undefined,
  });
  return apiRequest<ReconciliationRecord>(
    `${BASE}/lots/reconciliation${query}`,
    { signal },
  );
}
