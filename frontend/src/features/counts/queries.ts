import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  approveStockCount,
  cancelStockCount,
  getStockCount,
  listCountApprovals,
  listCountLines,
  listStockCounts,
  postStockCount,
  rejectStockCount,
  startStockCount,
  submitStockCount,
  type StockCountDecisionInput,
  type StockCountLineListParams,
  type StockCountListParams,
  type StockCountRecord,
} from "./api";
import type { ApiResult } from "@/lib/api/client";

export const countsKeys = {
  list: (params: StockCountListParams) =>
    ["stock-counts", "list", params] as const,
  session: (sessionId: string) => ["stock-counts", "session", sessionId] as const,
  lines: (sessionId: string, params: StockCountLineListParams) =>
    ["stock-counts", "lines", sessionId, params] as const,
  approvals: (sessionId: string) =>
    ["stock-counts", "approvals", sessionId] as const,
};

export function countsListQueryOptions(params: StockCountListParams = {}) {
  return queryOptions({
    queryKey: countsKeys.list(params),
    queryFn: ({ signal }) => listStockCounts(params, signal),
  });
}

/**
 * Session reads return `{ data, etag }`. The ETag is the optimistic-
 * concurrency token for every transition below.
 */
export function countSessionQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: countsKeys.session(sessionId),
    queryFn: ({ signal }) => getStockCount(sessionId, signal),
    enabled: Boolean(sessionId),
  });
}

export function countLinesQueryOptions(
  sessionId: string,
  params: StockCountLineListParams = {},
) {
  return queryOptions({
    queryKey: countsKeys.lines(sessionId, params),
    queryFn: ({ signal }) => listCountLines(sessionId, params, signal),
    enabled: Boolean(sessionId),
  });
}

export function countApprovalsQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: countsKeys.approvals(sessionId),
    queryFn: ({ signal }) => listCountApprovals(sessionId, {}, signal),
    enabled: Boolean(sessionId),
  });
}

function invalidateCounts(queryClient: QueryClient, sessionId?: string): void {
  void queryClient.invalidateQueries({ queryKey: ["stock-counts", "list"] });
  if (sessionId) {
    void queryClient.invalidateQueries({
      queryKey: countsKeys.session(sessionId),
      exact: true,
    });
    void queryClient.invalidateQueries({
      queryKey: ["stock-counts", "lines", sessionId],
    });
    void queryClient.invalidateQueries({
      queryKey: countsKeys.approvals(sessionId),
      exact: true,
    });
  }
}

/** Same stock keys the inventory feature refreshes after a posting. */
function invalidateStock(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-balances"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-valuation"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-log"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "stock-document"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lots"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lot"] });
  void queryClient.invalidateQueries({ queryKey: ["inventory", "lot-trace"] });
  void queryClient.invalidateQueries({
    queryKey: ["inventory", "lot-reconciliation"],
  });
}

/**
 * Always refetch the session before a transition and send its current ETag
 * as If-Match (falling back to the payload version when no ETag header is
 * present). This is what makes a post retry safe: a stale token can never
 * be reused after the server moved the version on.
 */
async function freshEtag(sessionId: string): Promise<string> {
  const current = await getStockCount(sessionId);
  return current.etag ?? `"${current.data.version}"`;
}

function adoptSession(
  queryClient: QueryClient,
  sessionId: string,
  result: ApiResult<StockCountRecord>,
): void {
  queryClient.setQueryData(countsKeys.session(sessionId), result);
}

export async function startCountAndInvalidate(
  queryClient: QueryClient,
  sessionId: string,
): Promise<ApiResult<StockCountRecord>> {
  const result = await startStockCount(sessionId, await freshEtag(sessionId));
  adoptSession(queryClient, sessionId, result);
  invalidateCounts(queryClient, sessionId);
  return result;
}

export async function submitCountAndInvalidate(
  queryClient: QueryClient,
  sessionId: string,
  reason?: string,
): Promise<ApiResult<StockCountRecord>> {
  const result = await submitStockCount(
    sessionId,
    { reason: reason?.trim() ? reason.trim() : null },
    await freshEtag(sessionId),
  );
  adoptSession(queryClient, sessionId, result);
  invalidateCounts(queryClient, sessionId);
  return result;
}

export async function decideCountAndInvalidate(
  queryClient: QueryClient,
  sessionId: string,
  decision: "APPROVED" | "REJECTED",
  input: StockCountDecisionInput,
): Promise<ApiResult<StockCountRecord>> {
  const etag = await freshEtag(sessionId);
  const result =
    decision === "APPROVED"
      ? await approveStockCount(sessionId, input, etag)
      : await rejectStockCount(sessionId, input, etag);
  adoptSession(queryClient, sessionId, result);
  invalidateCounts(queryClient, sessionId);
  return result;
}

export async function cancelCountAndInvalidate(
  queryClient: QueryClient,
  sessionId: string,
  reason: string,
): Promise<ApiResult<StockCountRecord>> {
  const result = await cancelStockCount(
    sessionId,
    { reason: reason.trim() },
    await freshEtag(sessionId),
  );
  adoptSession(queryClient, sessionId, result);
  invalidateCounts(queryClient, sessionId);
  return result;
}

/**
 * Posting moves real stock: refresh counts/sessions/lines and every stock
 * screen (balances, valuation, log, documents, lots) afterwards.
 */
export async function postCountAndInvalidate(
  queryClient: QueryClient,
  sessionId: string,
  reason: string,
): Promise<ApiResult<StockCountRecord>> {
  const result = await postStockCount(
    sessionId,
    { reason: reason.trim() || null },
    await freshEtag(sessionId),
  );
  adoptSession(queryClient, sessionId, result);
  invalidateCounts(queryClient, sessionId);
  invalidateStock(queryClient);
  return result;
}
