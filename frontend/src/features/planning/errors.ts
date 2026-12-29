import { ApiError, formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}

/** Per-row errors from a CSV import, when the server returns them in details. */
export function importRowErrors(error: unknown): string[] {
  if (!(error instanceof ApiError) || !error.details) {
    return [];
  }
  const rows = error.details.rows ?? error.details.errors;
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows
    .map((row) => {
      if (typeof row === "string") {
        return row;
      }
      if (row && typeof row === "object") {
        const record = row as Record<string, unknown>;
        const line = record.row ?? record.line ?? record.index;
        const message = record.message ?? record.error;
        if (typeof message === "string") {
          return line !== undefined
            ? t("common.row-message", "Row {line}: {message}", { line: String(line), message })
            : message;
        }
      }
      return null;
    })
    .filter((row): row is string => row !== null);
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** Optimistic-concurrency rejection (412 Precondition Failed, 409 Conflict). */
export function isStaleVersion(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 412 || error.status === 409)
  );
}
