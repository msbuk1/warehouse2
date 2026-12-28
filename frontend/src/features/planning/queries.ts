import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import type { PurchaseOrderOut } from "@/features/purchasing/api";
import {
  cancelPlannedPo,
  convertSuggestions,
  createPlannedPo,
  decidePlannedPo,
  forecastRange,
  generateSuggestions,
  getApprovalRecord,
  getForecast,
  getPlannedPo,
  getPolicy,
  importForecastsCsv,
  listAccuracy,
  listForecasts,
  listPlannedPos,
  listPolicies,
  listSuggestions,
  releasePlannedPo,
  reviewSuggestion,
  submitPlannedPo,
  updateForecast,
  updatePlannedPo,
  updatePolicy,
  upsertForecast,
  type AccuracyListParams,
  type ForecastListParams,
  type ForecastOut,
  type ForecastRangeInput,
  type ForecastRangeOut,
  type ForecastUpdateInput,
  type ForecastUpsertInput,
  type PlannedPoCreateInput,
  type PlannedPoListParams,
  type PlannedPoOut,
  type PlannedPoUpdateInput,
  type PolicyListParams,
  type PolicyOut,
  type PolicyUpdateInput,
  type SuggestionConvertOut,
  type SuggestionGenerateInput,
  type SuggestionGenerateOut,
  type SuggestionListParams,
  type SuggestionOut,
} from "./api";

export const planningKeys = {
  policies: (params: PolicyListParams) =>
    ["planning", "policies", params] as const,
  policy: (linkId: string) => ["planning", "policy", linkId] as const,
  forecasts: (params: ForecastListParams) =>
    ["planning", "forecasts", params] as const,
  forecast: (forecastId: string) =>
    ["planning", "forecast", forecastId] as const,
  accuracy: (params: AccuracyListParams) =>
    ["planning", "accuracy", params] as const,
  suggestions: (params: SuggestionListParams) =>
    ["planning", "suggestions", params] as const,
  plannedPos: (params: PlannedPoListParams) =>
    ["planning", "planned-pos", params] as const,
  plannedPo: (plannedPoId: string) =>
    ["planning", "planned-po", plannedPoId] as const,
  approval: (approvalId: string) => ["planning", "approval", approvalId] as const,
};

export function policiesQueryOptions(params: PolicyListParams = {}) {
  return queryOptions({
    queryKey: planningKeys.policies(params),
    queryFn: ({ signal }) => listPolicies(params, signal),
  });
}

export function policyQueryOptions(linkId: string) {
  return queryOptions({
    queryKey: planningKeys.policy(linkId),
    queryFn: ({ signal }) => getPolicy(linkId, signal),
    enabled: Boolean(linkId),
  });
}

export function forecastsQueryOptions(params: ForecastListParams = {}) {
  return queryOptions({
    queryKey: planningKeys.forecasts(params),
    queryFn: ({ signal }) => listForecasts(params, signal),
  });
}

export function forecastQueryOptions(forecastId: string) {
  return queryOptions({
    queryKey: planningKeys.forecast(forecastId),
    queryFn: ({ signal }) => getForecast(forecastId, signal),
    enabled: Boolean(forecastId),
  });
}

export function accuracyQueryOptions(params: AccuracyListParams = {}) {
  return queryOptions({
    queryKey: planningKeys.accuracy(params),
    queryFn: ({ signal }) => listAccuracy(params, signal),
  });
}

export function suggestionsQueryOptions(params: SuggestionListParams = {}) {
  return queryOptions({
    queryKey: planningKeys.suggestions(params),
    queryFn: ({ signal }) => listSuggestions(params, signal),
  });
}

export function plannedPosQueryOptions(params: PlannedPoListParams = {}) {
  return queryOptions({
    queryKey: planningKeys.plannedPos(params),
    queryFn: ({ signal }) => listPlannedPos(params, signal),
  });
}

export function plannedPoQueryOptions(plannedPoId: string) {
  return queryOptions({
    queryKey: planningKeys.plannedPo(plannedPoId),
    queryFn: ({ signal }) => getPlannedPo(plannedPoId, signal),
    enabled: Boolean(plannedPoId),
  });
}

/**
 * Approval summary for a planned PO (feature 19 detail payload carries only
 * `approval_id`). No retry: a 403 (no `approvals:view`) is a stable answer,
 * and the caller falls back to the header status.
 */
export function approvalQueryOptions(approvalId: string) {
  return queryOptions({
    queryKey: planningKeys.approval(approvalId),
    queryFn: ({ signal }) => getApprovalRecord(approvalId, signal),
    enabled: Boolean(approvalId),
    retry: false,
  });
}

function invalidateForecasts(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["planning", "forecasts"] });
  void queryClient.invalidateQueries({ queryKey: ["planning", "forecast"] });
  void queryClient.invalidateQueries({ queryKey: ["planning", "accuracy"] });
}

function invalidateSuggestions(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["planning", "suggestions"] });
}

function invalidatePolicies(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["planning", "policies"] });
  void queryClient.invalidateQueries({ queryKey: ["planning", "policy"] });
}

export async function upsertForecastAndInvalidate(
  queryClient: QueryClient,
  input: ForecastUpsertInput,
): Promise<ApiResult<ForecastOut>> {
  const saved = await upsertForecast(input);
  queryClient.setQueryData(planningKeys.forecast(saved.data.id), saved);
  invalidateForecasts(queryClient);
  return saved;
}

export async function updateForecastAndInvalidate(
  queryClient: QueryClient,
  forecastId: string,
  input: ForecastUpdateInput,
  version: number,
): Promise<ApiResult<ForecastOut>> {
  const saved = await updateForecast(forecastId, input, version);
  queryClient.setQueryData(planningKeys.forecast(forecastId), saved);
  invalidateForecasts(queryClient);
  return saved;
}

export async function forecastRangeAndInvalidate(
  queryClient: QueryClient,
  input: ForecastRangeInput,
): Promise<ApiResult<ForecastRangeOut>> {
  const saved = await forecastRange(input);
  invalidateForecasts(queryClient);
  return saved;
}

export async function importForecastsAndInvalidate(
  queryClient: QueryClient,
  file: File,
) {
  const result = await importForecastsCsv(file);
  invalidateForecasts(queryClient);
  return result;
}

export async function updatePolicyAndInvalidate(
  queryClient: QueryClient,
  linkId: string,
  input: PolicyUpdateInput,
  version: number,
): Promise<ApiResult<PolicyOut>> {
  const saved = await updatePolicy(linkId, input, version);
  queryClient.setQueryData(planningKeys.policy(linkId), saved);
  invalidatePolicies(queryClient);
  return saved;
}

export async function generateSuggestionsAndInvalidate(
  queryClient: QueryClient,
  input: SuggestionGenerateInput,
): Promise<ApiResult<SuggestionGenerateOut>> {
  const result = await generateSuggestions(input);
  invalidateSuggestions(queryClient);
  return result;
}

export async function reviewSuggestionAndInvalidate(
  queryClient: QueryClient,
  suggestionId: string,
  version: number,
): Promise<ApiResult<SuggestionOut>> {
  const reviewed = await reviewSuggestion(suggestionId, version);
  invalidateSuggestions(queryClient);
  return reviewed;
}

function invalidatePlannedPos(queryClient: QueryClient, plannedPoId?: string): void {
  void queryClient.invalidateQueries({ queryKey: ["planning", "planned-pos"] });
  if (plannedPoId) {
    void queryClient.invalidateQueries({
      queryKey: planningKeys.plannedPo(plannedPoId),
    });
  }
}

export function etagForPlannedPo(result: ApiResult<PlannedPoOut>): string {
  return result.etag ?? `"${result.data.version}"`;
}

export async function convertSuggestionsAndInvalidate(
  queryClient: QueryClient,
  suggestionIds: string[],
): Promise<ApiResult<SuggestionConvertOut>> {
  const result = await convertSuggestions(suggestionIds);
  invalidateSuggestions(queryClient);
  invalidatePlannedPos(queryClient);
  return result;
}

export async function createPlannedPoAndInvalidate(
  queryClient: QueryClient,
  input: PlannedPoCreateInput,
): Promise<ApiResult<PlannedPoOut>> {
  const created = await createPlannedPo(input);
  queryClient.setQueryData(planningKeys.plannedPo(created.data.id), created);
  invalidatePlannedPos(queryClient, created.data.id);
  return created;
}

export async function updatePlannedPoAndInvalidate(
  queryClient: QueryClient,
  plannedPoId: string,
  input: PlannedPoUpdateInput,
  etag: string,
): Promise<ApiResult<PlannedPoOut>> {
  const updated = await updatePlannedPo(plannedPoId, input, etag);
  queryClient.setQueryData(planningKeys.plannedPo(plannedPoId), updated);
  invalidatePlannedPos(queryClient, plannedPoId);
  return updated;
}

export async function submitPlannedPoAndInvalidate(
  queryClient: QueryClient,
  plannedPoId: string,
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  const submitted = await submitPlannedPo(plannedPoId, reason);
  queryClient.setQueryData(planningKeys.plannedPo(plannedPoId), submitted);
  invalidatePlannedPos(queryClient, plannedPoId);
  return submitted;
}

export async function decidePlannedPoAndInvalidate(
  queryClient: QueryClient,
  plannedPoId: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  const decided = await decidePlannedPo(plannedPoId, decision, reason);
  queryClient.setQueryData(planningKeys.plannedPo(plannedPoId), decided);
  invalidatePlannedPos(queryClient, plannedPoId);
  return decided;
}

export async function releasePlannedPoAndInvalidate(
  queryClient: QueryClient,
  plannedPoId: string,
): Promise<ApiResult<PurchaseOrderOut>> {
  const released = await releasePlannedPo(plannedPoId);
  invalidatePlannedPos(queryClient, plannedPoId);
  return released;
}

export async function cancelPlannedPoAndInvalidate(
  queryClient: QueryClient,
  plannedPoId: string,
  reason: string,
): Promise<ApiResult<PlannedPoOut>> {
  const cancelled = await cancelPlannedPo(plannedPoId, reason);
  queryClient.setQueryData(planningKeys.plannedPo(plannedPoId), cancelled);
  invalidatePlannedPos(queryClient, plannedPoId);
  return cancelled;
}
