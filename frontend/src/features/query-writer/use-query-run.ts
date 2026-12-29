import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  createQueryExport,
  extractPlaceholders,
  queryErrorMessage,
  runQuery,
  type QueryRunCreate,
  type QueryRunOut,
} from "./api";
import { queryWriterKeys } from "./queries";

import { t } from "@/lib/labels";

/** The row limit as a number, null for the default, or what is wrong with it. */
export function parseRowLimit(text: string, max: number): number | null | string {
  if (!text.trim()) {
    return null;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    return t(
      "query-writer.the-row-limit-must-be-a-whole",
      "The row limit must be a whole number of at least 1.",
    );
  }
  if (value > max) {
    return t(
      "query-writer.the-row-limit-must-not-exceed-max",
      "The row limit must not exceed {max}.",
      { max },
    );
  }
  return value;
}

/** A raw SQL run with every placeholder bound, or what is missing. */
export function rawRunPayload(
  sql: string,
  values: Record<string, string>,
  limit: number | null,
  savedQueryId: string | null = null,
): QueryRunCreate | string {
  const params: Record<string, string> = {};
  for (const name of extractPlaceholders(sql)) {
    const value = values[name] ?? "";
    if (value.trim() === "") {
      return t("query-writer.enter-a-value-for-name", "Enter a value for :{name}.", { name });
    }
    params[name] = value;
  }
  return { mode: "RAW", sql, params, limit, saved_query_id: savedQueryId };
}

/**
 * Run and export queries for Query Writer and the record inspector. Both use
 * the same endpoints, so validation, limits, history and audit are the same
 * (INS-06).
 */
export function useQueryRun({ onExportQueued }: { onExportQueued?: () => void } = {}) {
  const queryClient = useQueryClient();
  const [lastRun, setLastRun] = useState<{
    payload: QueryRunCreate;
    result: QueryRunOut;
  } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [exportId, setExportId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const runMutation = useMutation({
    mutationFn: runQuery,
    onSuccess: (result, payload) => {
      setRunError(null);
      setLastRun({ payload, result });
    },
    onError: (error) => {
      setRunError(queryErrorMessage(error, t("query-writer.the-query-could-not-be-run", "The query could not be run.")));
      setLastRun(null);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryWriterKeys.runs() });
    },
  });

  const exportMutation = useMutation({
    mutationFn: createQueryExport,
    onSuccess: (created) => {
      setExportId(created.export_id);
      onExportQueued?.();
    },
    onError: (error) =>
      setExportError(queryErrorMessage(error, t("query-writer.the-export-could-not-be-started", "The export could not be started."))),
  });

  return {
    lastRun,
    runError,
    setRunError,
    exportId,
    exportError,
    running: runMutation.isPending,
    exporting: exportMutation.isPending,
    run: (payload: QueryRunCreate) => {
      setRunError(null);
      runMutation.mutate(payload);
    },
    /** Export the query of the last run, without its row limit. */
    exportLast: () => {
      if (!lastRun) {
        return;
      }
      const { mode, sql, params, definition } = lastRun.payload;
      setExportId(null);
      setExportError(null);
      exportMutation.mutate(
        mode === "RAW" ? { mode, sql, params } : { mode, definition },
      );
    },
  };
}

export type QueryRunState = ReturnType<typeof useQueryRun>;
