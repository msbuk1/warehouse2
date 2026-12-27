import { ApiError, formatApiErrorMessage } from "@/lib/api/client";

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function isReauthenticationRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === "reauthentication_required";
}

export interface ChangedLine {
  line_id: string | null;
  purchase_invoice_id: string | null;
  invoice_number: string | null;
  supplier_id: string;
  reason: string;
}

/**
 * Confirm-stale 422 (chunk 2): the server returns
 * `details.changed_lines` — lines whose live balances/splits drifted
 * from the proposal. Parse defensively; anything else renders the
 * plain error message.
 */
export function changedLinesFromError(error: unknown): ChangedLine[] {
  if (!(error instanceof ApiError) || !error.details) {
    return [];
  }
  const raw = error.details.changed_lines;
  if (!Array.isArray(raw)) {
    return [];
  }
  const lines: ChangedLine[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    lines.push({
      line_id: typeof record.line_id === "string" ? record.line_id : null,
      purchase_invoice_id:
        typeof record.purchase_invoice_id === "string"
          ? record.purchase_invoice_id
          : null,
      invoice_number:
        typeof record.invoice_number === "string" ? record.invoice_number : null,
      supplier_id: typeof record.supplier_id === "string" ? record.supplier_id : "",
      reason: typeof record.reason === "string" ? record.reason : "changed",
    });
  }
  return lines;
}
