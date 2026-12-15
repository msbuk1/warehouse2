import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type { ApprovalRecord } from "@/lib/api/identity";
import type { components } from "@/lib/api/schema";

/**
 * Hand-written client for feature 20 (stock counts). Types come from the
 * generated schema (regenerated for chunk A); paths are `/api/v1/stock-counts`.
 * Quantities and values cross the API boundary as decimal strings end to
 * end — never floats. `apiMutation` sends an `Idempotency-Key` per call.
 * Session transitions (PATCH/start/submit/approve/reject/cancel/post) also
 * send `If-Match` with the session ETag; callers refetch the session first
 * (see `queries.ts`) so a stale ETag never blocks a retry.
 *
 * Blind presenting is server-side (single presenter in the backend): while
 * COUNTING for an actor without `inventory:count:approve`, `snapshot_qty`,
 * the frozen variance fields and `variance_value_at_submit` are null. The UI
 * renders snapshot/variance columns only when the payload carries them.
 */

export type StockCountStatus = components["schemas"]["StockCountOut"]["status"];
export type StockCountRecord = components["schemas"]["StockCountOut"];
export type StockCountLineRecord = components["schemas"]["StockCountLineOut"];
export type StockCountCreateInput =
  components["schemas"]["StockCountCreateRequest"];
export type StockCountPatchInput =
  components["schemas"]["StockCountPatchRequest"];
export type StockCountLinePutInput =
  components["schemas"]["StockCountLinePutRequest"];
export type StockCountLineAddInput =
  components["schemas"]["StockCountLineAddRequest"];
export type StockCountSubmitInput =
  components["schemas"]["StockCountSubmitRequest"];
export type StockCountDecisionInput =
  components["schemas"]["StockCountDecisionRequest"];
export type StockCountCancelInput =
  components["schemas"]["StockCountCancelRequest"];
export type StockCountPostInput = components["schemas"]["StockCountPostRequest"];
export type { ApprovalRecord };

export interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface StockCountListParams {
  page?: number;
  pageSize?: number;
  warehouseId?: string;
  status?: StockCountStatus | "";
}

export interface StockCountLineListParams {
  page?: number;
  pageSize?: number;
  locationId?: string;
  productId?: string;
  lotId?: string;
  counted?: "only" | "missing" | "";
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

function ifMatch(etag: string | null): Record<string, string> | undefined {
  return etag ? { "If-Match": etag } : undefined;
}

export function listStockCounts(
  params: StockCountListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<StockCountRecord>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    warehouse_id: params.warehouseId || undefined,
    status: params.status || undefined,
  });
  return apiRequest<PageEnvelope<StockCountRecord> | StockCountRecord[]>(
    `${BASE}/stock-counts${query}`,
    { signal },
  ).then(normalizePage);
}

/** Session read plus its ETag; transitions send the ETag back as If-Match. */
export function getStockCount(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ApiResult<StockCountRecord>> {
  return apiRequestWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}`,
    { signal },
  );
}

export function createStockCount(
  input: StockCountCreateInput,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(`${BASE}/stock-counts`, {
    body: input,
  });
}

export function patchStockCount(
  sessionId: string,
  input: StockCountPatchInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}`,
    { method: "PATCH", body: input, headers: ifMatch(etag) },
  );
}

export function startStockCount(
  sessionId: string,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/start`,
    { body: {}, headers: ifMatch(etag) },
  );
}

export function listCountLines(
  sessionId: string,
  params: StockCountLineListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<StockCountLineRecord>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    location_id: params.locationId || undefined,
    product_id: params.productId || undefined,
    lot_id: params.lotId || undefined,
    counted: params.counted || undefined,
  });
  return apiRequest<
    PageEnvelope<StockCountLineRecord> | StockCountLineRecord[]
  >(`${BASE}/stock-counts/${sessionId}/lines${query}`, { signal }).then(
    normalizePage,
  );
}

export function putCountLine(
  sessionId: string,
  lineId: string,
  input: StockCountLinePutInput,
): Promise<StockCountLineRecord> {
  return apiMutation<StockCountLineRecord>(
    `${BASE}/stock-counts/${sessionId}/lines/${lineId}`,
    { method: "PUT", body: input },
  );
}

export function addCountLine(
  sessionId: string,
  input: StockCountLineAddInput,
): Promise<StockCountLineRecord> {
  return apiMutation<StockCountLineRecord>(
    `${BASE}/stock-counts/${sessionId}/lines`,
    { body: input },
  );
}

export function submitStockCount(
  sessionId: string,
  input: StockCountSubmitInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/submit`,
    { body: input, headers: ifMatch(etag) },
  );
}

export function approveStockCount(
  sessionId: string,
  input: StockCountDecisionInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/approve`,
    { body: input, headers: ifMatch(etag) },
  );
}

export function rejectStockCount(
  sessionId: string,
  input: StockCountDecisionInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/reject`,
    { body: input, headers: ifMatch(etag) },
  );
}

export function cancelStockCount(
  sessionId: string,
  input: StockCountCancelInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/cancel`,
    { body: input, headers: ifMatch(etag) },
  );
}

export function postStockCount(
  sessionId: string,
  input: StockCountPostInput,
  etag: string | null,
): Promise<ApiResult<StockCountRecord>> {
  return apiMutationWithMeta<StockCountRecord>(
    `${BASE}/stock-counts/${sessionId}/post`,
    { body: input, headers: ifMatch(etag) },
  );
}

export function listCountApprovals(
  sessionId: string,
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ApprovalRecord>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
  });
  return apiRequest<PageEnvelope<ApprovalRecord> | ApprovalRecord[]>(
    `${BASE}/stock-counts/${sessionId}/approvals${query}`,
    { signal },
  ).then(normalizePage);
}
