import { queryOptions } from "@tanstack/react-query";

import {
  getQuerySchema,
  listQueryRuns,
  listSavedQueries,
} from "./api";

export const queryWriterKeys = {
  schema: () => ["query-writer", "schema"] as const,
  saved: () => ["query-writer", "saved"] as const,
  runs: () => ["query-writer", "runs"] as const,
};

export function querySchemaQueryOptions() {
  return queryOptions({
    queryKey: queryWriterKeys.schema(),
    queryFn: ({ signal }) => getQuerySchema(signal),
    staleTime: 60_000,
  });
}

export function savedQueriesQueryOptions() {
  return queryOptions({
    queryKey: queryWriterKeys.saved(),
    queryFn: ({ signal }) => listSavedQueries(signal),
  });
}

export function queryRunsQueryOptions() {
  return queryOptions({
    queryKey: queryWriterKeys.runs(),
    queryFn: ({ signal }) => listQueryRuns(signal),
  });
}
