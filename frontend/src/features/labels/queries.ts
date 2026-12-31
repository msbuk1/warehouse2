import { listLabelFilters, listLabels, listLanguages, type LabelListParams } from "./api";

export const labelKeys = {
  all: ["labels"] as const,
  lists: ["labels", "list"] as const,
  list: (params: LabelListParams) => ["labels", "list", params] as const,
  filters: ["labels", "filters"] as const,
  languages: ["labels", "languages"] as const,
};

export function labelsQueryOptions(params: LabelListParams) {
  return {
    queryKey: labelKeys.list(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listLabels(params, signal),
  };
}

export function labelFiltersQueryOptions() {
  return {
    queryKey: labelKeys.filters,
    queryFn: ({ signal }: { signal: AbortSignal }) => listLabelFilters(signal),
    // The list only changes when a new version of the application is installed.
    staleTime: Infinity,
  };
}

export function languagesQueryOptions() {
  return {
    queryKey: labelKeys.languages,
    queryFn: ({ signal }: { signal: AbortSignal }) => listLanguages(signal),
  };
}
