import { listLabels, listLanguages, type LabelListParams } from "./api";

export const labelKeys = {
  all: ["labels"] as const,
  lists: ["labels", "list"] as const,
  list: (params: LabelListParams) => ["labels", "list", params] as const,
  languages: ["labels", "languages"] as const,
};

export function labelsQueryOptions(params: LabelListParams) {
  return {
    queryKey: labelKeys.list(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listLabels(params, signal),
  };
}

export function languagesQueryOptions() {
  return {
    queryKey: labelKeys.languages,
    queryFn: ({ signal }: { signal: AbortSignal }) => listLanguages(signal),
  };
}
