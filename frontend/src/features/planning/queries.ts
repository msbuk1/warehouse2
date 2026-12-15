import { queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ApiResult } from "@/lib/api/client";
import {
  generateSuggestions,
  getForecast,
  getPolicy,
  importForecastsCsv,
  listAccuracy,
  listForecasts,
  listPolicies,
  listSuggestions,
  reviewSuggestion,
  updateForecast,
  updatePolicy,
  upsertForecast,
  type AccuracyListParams,
  type ForecastListParams,
  type ForecastOut,
  type ForecastUpdateInput,
  type ForecastUpsertInput,
  type PolicyListParams,
  type PolicyOut,
  type PolicyUpdateInput,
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
