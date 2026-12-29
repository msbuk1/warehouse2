import { ApiError } from "@/lib/api/client";
import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type { ApprovalRecord } from "@/lib/api/identity";
import type { PurchaseOrderOut, PurchasePriceSource } from "@/features/purchasing/api";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 18 (planning: policies, forecasts,
 * accuracy, reorder suggestions) extended by feature 19 (planned purchase
 * orders and suggestion conversion). Types mirror
 * `backend/app/domains/planning/schemas.py`: quantities cross the API
 * boundary as decimal strings; writes use `apiMutationWithMeta` (auto
 * Idempotency-Key) and If-Match version headers on PATCH/review.
 *
 * Verified against the frozen backend (chunk A/B): the planned-PO detail
 * carries only `approval_id` / `released_po_id` — no approval status/value
 * and no supplier/warehouse/product names — so callers resolve labels from
 * master data and (optionally) fetch the approval record by id.
 */

export type PlanningMethod = "MANUAL" | "CALCULATED";
export type ForecastPeriodType = "MONTH" | "WEEK";
export type ForecastSource = "MANUAL" | "STATISTICAL" | "PROMOTIONAL";
export type SuggestionStatus = "OPEN" | "SUPPRESSED" | "REVIEWED" | "CONVERTED";
export type SuppressionReason = "OPEN_PO_COVERS_GAP" | "PLANNED_PO_ACTIVE";

export interface PolicyOut {
  id: string;
  product_id: string;
  warehouse_id: string;
  reorder_point: string | null;
  safety_stock: string;
  moq: string;
  order_multiple: string | null;
  lead_time_days: number | null;
  planning_method: PlanningMethod;
  is_incomplete: boolean;
  effective_reorder_point: string | null;
  rop_flags: string[];
  actual_lead_time_days: string | null;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface PolicyUpdateInput {
  reorder_point?: string | null;
  safety_stock?: string | null;
  moq?: string | null;
  order_multiple?: string | null;
  lead_time_days?: number | null;
  planning_method?: PlanningMethod | null;
}

export interface PolicyListParams {
  page?: number;
  pageSize?: number;
  productId?: string;
  warehouseId?: string;
}

export interface ForecastOut {
  id: string;
  product_id: string;
  warehouse_id: string;
  period_type: ForecastPeriodType;
  period_start: string;
  quantity: string;
  confidence: number | null;
  source: ForecastSource;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface ForecastUpsertInput {
  product_id: string;
  warehouse_id: string;
  period_type: ForecastPeriodType;
  period_start: string;
  quantity: string;
  confidence?: number | null;
  source: ForecastSource;
}

export interface ForecastUpdateInput {
  quantity?: string | null;
  confidence?: number | null;
  source?: ForecastSource | null;
}

export interface ForecastRangeInput {
  product_id: string;
  warehouse_id: string;
  period_type: ForecastPeriodType;
  period_start: string;
  period_stop: string;
  /** Total for the whole range; the server splits it across the periods. */
  quantity: string;
  confidence?: number | null;
  source: ForecastSource;
}

export interface ForecastRangeOut {
  periods: number;
  created: number;
  updated: number;
  unchanged: number;
  forecasts: ForecastOut[];
}

export interface ForecastListParams {
  page?: number;
  pageSize?: number;
  productId?: string;
  warehouseId?: string;
  periodType?: ForecastPeriodType | "";
  periodStartFrom?: string;
  periodStartTo?: string;
}

export interface ForecastImportRejectedOut {
  row: number;
  message: string;
}

export interface ForecastImportOut {
  created: number;
  updated: number;
  unchanged: number;
  rejected: ForecastImportRejectedOut[];
}

export interface AccuracyOut {
  product_id: string;
  product_code: string;
  warehouse_id: string;
  warehouse_code: string;
  period_type: ForecastPeriodType;
  period_start: string;
  forecast_quantity: string;
  actual_quantity: string;
  accuracy: string | null;
}

export interface AccuracyListParams {
  periodType?: ForecastPeriodType;
  periodFrom?: string;
  periodTo?: string;
  productId?: string;
  warehouseId?: string;
}

export interface SuggestionOut {
  id: string;
  product_id: string;
  warehouse_id: string;
  supplier_id: string | null;
  status: SuggestionStatus;
  suppression_reason: SuppressionReason | null;
  sellable_on_hand: string;
  allocated: string;
  backordered: string;
  committed: string;
  on_order: string;
  inventory_position: string;
  rop_used: string | null;
  safety_stock: string;
  moq: string;
  order_multiple: string | null;
  lead_time_days: number | null;
  forecast_period_type: ForecastPeriodType | null;
  forecast_period_start: string | null;
  forecast_quantity: string | null;
  recommended_qty: string | null;
  generated_at: string;
  generated_by: string;
  horizon_as_at: string;
  available: string;
  no_supplier: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface SuggestionListParams {
  page?: number;
  pageSize?: number;
  status?: SuggestionStatus | "";
  warehouseId?: string;
  supplierId?: string;
  noSupplier?: boolean;
}

export interface SuggestionGenerateInput {
  warehouse_id?: string | null;
  supplier_id?: string | null;
}

export interface SuggestionGenerateOut {
  horizon_as_at: string;
  open: number;
  suppressed: number;
  deleted_stale: number;
  skipped_no_rop: number;
}

export interface PlanningPage<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

const BASE = "/api/v1";
const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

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

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export function listPolicies(
  params: PolicyListParams = {},
  signal?: AbortSignal,
): Promise<PlanningPage<PolicyOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    product_id: params.productId,
    warehouse_id: params.warehouseId,
  });
  return apiRequest<PlanningPage<PolicyOut>>(`${BASE}/planning/policies${query}`, {
    signal,
  });
}

export function getPolicy(
  linkId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PolicyOut>> {
  return apiRequestWithMeta<PolicyOut>(`${BASE}/planning/policies/${linkId}`, {
    signal,
  });
}

export function updatePolicy(
  linkId: string,
  input: PolicyUpdateInput,
  version: number,
): Promise<ApiResult<PolicyOut>> {
  return apiMutationWithMeta<PolicyOut>(`${BASE}/planning/policies/${linkId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": `"${version}"` },
  });
}

// ---------------------------------------------------------------------------
// Forecasts
// ---------------------------------------------------------------------------

export function listForecasts(
  params: ForecastListParams = {},
  signal?: AbortSignal,
): Promise<PlanningPage<ForecastOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    product_id: params.productId,
    warehouse_id: params.warehouseId,
    period_type: params.periodType || undefined,
    period_start_from: params.periodStartFrom,
    period_start_to: params.periodStartTo,
  });
  return apiRequest<PlanningPage<ForecastOut>>(
    `${BASE}/planning/forecasts${query}`,
    { signal },
  );
}

export function getForecast(
  forecastId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ForecastOut>> {
  return apiRequestWithMeta<ForecastOut>(
    `${BASE}/planning/forecasts/${forecastId}`,
    { signal },
  );
}

export function upsertForecast(
  input: ForecastUpsertInput,
): Promise<ApiResult<ForecastOut>> {
  return apiMutationWithMeta<ForecastOut>(`${BASE}/planning/forecasts`, {
    method: "POST",
    body: input,
  });
}

export function updateForecast(
  forecastId: string,
  input: ForecastUpdateInput,
  version: number,
): Promise<ApiResult<ForecastOut>> {
  return apiMutationWithMeta<ForecastOut>(
    `${BASE}/planning/forecasts/${forecastId}`,
    {
      method: "PATCH",
      body: input,
      headers: { "If-Match": `"${version}"` },
    },
  );
}

export function forecastRange(
  input: ForecastRangeInput,
): Promise<ApiResult<ForecastRangeOut>> {
  return apiMutationWithMeta<ForecastRangeOut>(
    `${BASE}/planning/forecasts/range`,
    {
      method: "POST",
      body: input,
    },
  );
}

interface ErrorPayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown> | null;
    request_id?: string | null;
  };
}

async function toApiError(response: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as ErrorPayload).error === "object"
  ) {
    const error = (payload as ErrorPayload).error;
    return new ApiError(
      response.status,
      error.code,
      error.message,
      error.details ?? null,
      error.request_id ?? null,
    );
  }
  return new ApiError(
    response.status,
    `http_${response.status}`,
    response.statusText || t("common.the-request-failed", "The request failed."),
  );
}

/** CSV import posts multipart, so it cannot use the JSON shared client. */
export async function importForecastsCsv(
  file: File,
): Promise<ForecastImportOut> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE_URL}${BASE}/planning/forecasts/import`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: form,
  });
  if (!response.ok) {
    const error = await toApiError(response);
    if (error.code === "mfa_required" && typeof window !== "undefined") {
      window.location.assign("/mfa");
    }
    throw error;
  }
  return (await response.json()) as ForecastImportOut;
}

// ---------------------------------------------------------------------------
// Accuracy (bare list)
// ---------------------------------------------------------------------------

export async function listAccuracy(
  params: AccuracyListParams = {},
  signal?: AbortSignal,
): Promise<AccuracyOut[]> {
  const query = queryString({
    period_type: params.periodType,
    period_from: params.periodFrom,
    period_to: params.periodTo,
    product_id: params.productId,
    warehouse_id: params.warehouseId,
  });
  const payload = await apiRequest<AccuracyOut[] | PlanningPage<AccuracyOut>>(
    `${BASE}/planning/accuracy${query}`,
    { signal },
  );
  return Array.isArray(payload) ? payload : payload.data;
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export function listSuggestions(
  params: SuggestionListParams = {},
  signal?: AbortSignal,
): Promise<PlanningPage<SuggestionOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    status: params.status || undefined,
    warehouse_id: params.warehouseId,
    supplier_id: params.supplierId,
    no_supplier: params.noSupplier,
  });
  return apiRequest<PlanningPage<SuggestionOut>>(
    `${BASE}/planning/suggestions${query}`,
    { signal },
  );
}

export function generateSuggestions(
  input: SuggestionGenerateInput = {},
): Promise<ApiResult<SuggestionGenerateOut>> {
  return apiMutationWithMeta<SuggestionGenerateOut>(
    `${BASE}/planning/suggestions/generate`,
    { method: "POST", body: input },
  );
}

export function reviewSuggestion(
  suggestionId: string,
  version: number,
): Promise<ApiResult<SuggestionOut>> {
  return apiMutationWithMeta<SuggestionOut>(
    `${BASE}/planning/suggestions/${suggestionId}/review`,
    {
      method: "POST",
      body: {},
      headers: { "If-Match": `"${version}"` },
    },
  );
}

// ---------------------------------------------------------------------------
// Planned purchase orders + suggestion conversion (feature 19)
// ---------------------------------------------------------------------------

export type PlannedPoStatus = "DRAFT" | "APPROVED" | "ORDERED" | "CANCELLED";

export interface PlannedPoLineOut {
  id: string;
  line_number: number;
  product_id: string;
  quantity: string;
  required_date: string | null;
  estimated_unit_cost: string | null;
  price_source: PurchasePriceSource | null;
  notes: string | null;
  source_suggestion_id: string | null;
}

export interface PlannedPoOut {
  id: string;
  document_type: string;
  document_number: string;
  status: PlannedPoStatus;
  version: number;
  currency_code: string;
  supplier_id: string;
  warehouse_id: string;
  notes: string | null;
  requested_date: string | null;
  approval_id: string | null;
  released_po_id: string | null;
  created_by_user_id: string | null;
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  lines: PlannedPoLineOut[];
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface PlannedPoLineInput {
  /** The saved line this one replaces, so that it keeps its price. */
  id?: string;
  product_id: string;
  quantity: string;
  required_date?: string | null;
  estimated_unit_cost?: string | null;
  notes?: string | null;
  source_suggestion_id?: string | null;
}

export interface PlannedPoCreateInput {
  supplier_id: string;
  warehouse_id: string;
  notes?: string | null;
  requested_date?: string | null;
  lines: PlannedPoLineInput[];
}

export interface PlannedPoUpdateInput {
  supplier_id?: string | null;
  warehouse_id?: string | null;
  notes?: string | null;
  requested_date?: string | null;
  lines?: PlannedPoLineInput[] | null;
}

export interface PlannedPoListParams {
  page?: number;
  pageSize?: number;
  supplierId?: string;
  warehouseId?: string;
  status?: PlannedPoStatus | "";
}

export interface SuggestionConvertOut {
  planned_purchase_orders: Array<{
    id: string;
    document_number: string;
    supplier_id: string;
    warehouse_id: string;
    line_count: number;
    suggestion_ids: string[];
  }>;
}

export function convertSuggestions(
  suggestionIds: string[],
): Promise<ApiResult<SuggestionConvertOut>> {
  return apiMutationWithMeta<SuggestionConvertOut>(
    `${BASE}/planning/suggestions/convert`,
    { method: "POST", body: { suggestion_ids: suggestionIds } },
  );
}

export function listPlannedPos(
  params: PlannedPoListParams = {},
  signal?: AbortSignal,
): Promise<PlanningPage<PlannedPoOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    supplier_id: params.supplierId,
    warehouse_id: params.warehouseId,
    status: params.status || undefined,
  });
  return apiRequest<PlanningPage<PlannedPoOut>>(
    `${BASE}/planning/planned-pos${query}`,
    { signal },
  );
}

export function getPlannedPo(
  plannedPoId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PlannedPoOut>> {
  return apiRequestWithMeta<PlannedPoOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}`,
    { signal },
  );
}

export function createPlannedPo(
  input: PlannedPoCreateInput,
): Promise<ApiResult<PlannedPoOut>> {
  return apiMutationWithMeta<PlannedPoOut>(`${BASE}/planning/planned-pos`, {
    method: "POST",
    body: input,
  });
}

/**
 * PATCH a draft planned PO. `etag` is the ETag returned by the last
 * GET/PATCH (sent as If-Match); a 409 means the record moved on.
 */
export function updatePlannedPo(
  plannedPoId: string,
  input: PlannedPoUpdateInput,
  etag: string,
): Promise<ApiResult<PlannedPoOut>> {
  return apiMutationWithMeta<PlannedPoOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export function submitPlannedPo(
  plannedPoId: string,
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  return apiMutationWithMeta<PlannedPoOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}/submit`,
    { method: "POST", body: { reason } },
  );
}

export function decidePlannedPo(
  plannedPoId: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  return apiMutationWithMeta<PlannedPoOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}/decide`,
    { method: "POST", body: { decision, reason } },
  );
}

export function releasePlannedPo(
  plannedPoId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  return apiMutationWithMeta<PurchaseOrderOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}/release`,
    { method: "POST", body: {} },
  );
}

export function cancelPlannedPo(
  plannedPoId: string,
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  return apiMutationWithMeta<PlannedPoOut>(
    `${BASE}/planning/planned-pos/${plannedPoId}/cancel`,
    { method: "POST", body: { reason } },
  );
}

/**
 * The approval record behind a planned PO's `approval_id` (feature 03
 * `GET /admin/approvals/{id}`, `approvals:view`). The planned-PO payload
 * itself has no approval status/value fields. Callers treat a failure
 * (e.g. no `approvals:view`) as "unknown" and fall back to the header.
 */
export function getApprovalRecord(
  approvalId: string,
  signal?: AbortSignal,
): Promise<ApprovalRecord> {
  return apiRequest<ApprovalRecord>(`${BASE}/admin/approvals/${approvalId}`, {
    signal,
  });
}
