import type { StatusPillTone } from "@/components/ui/status-pill";
import { sentenceCase } from "@/lib/wording";

/**
 * Purchase-invoice vocabulary (feature 11). Statuses are word codes from
 * the backend (RECORDED -> PARTIALLY_PAID -> PAID, plus VOID); match
 * results are MATCHED / PRICE_VARIANCE / QUANTITY_VARIANCE / UNMATCHED.
 * Price variance is flagged, never blocking (ADR-0007/0043).
 */

export const PURCHASE_INVOICE_PAGE_SIZE = 8;

export const INVOICE_VIEW_PERMISSION = "purchasing:invoice:view";
export const INVOICE_CREATE_PERMISSION = "purchasing:invoice:create";
export const INVOICE_VOID_PERMISSION = "purchasing:invoice:void";

/** PO statuses an invoice may be recorded against (stock needs 40/50). */
export const INVOICEABLE_PO_STATUSES: readonly number[] = [30, 40, 50];

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  RECORDED: "Recorded",
  PARTIALLY_PAID: "Partly paid",
  PAID: "Paid",
  VOID: "Void",
};

export const INVOICE_STATUS_TONES: Record<string, StatusPillTone> = {
  RECORDED: "default",
  PARTIALLY_PAID: "warning",
  PAID: "success",
  VOID: "danger",
};

export function invoiceStatusLabel(status: string): string {
  return INVOICE_STATUS_LABELS[status] ?? sentenceCase(status);
}

export function invoiceStatusTone(status: string): StatusPillTone {
  return INVOICE_STATUS_TONES[status] ?? "default";
}

export const INVOICE_STATUS_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "RECORDED", label: "Recorded" },
  { value: "PARTIALLY_PAID", label: "Partly paid" },
  { value: "PAID", label: "Paid" },
  { value: "VOID", label: "Void" },
];

export const MATCH_RESULT_LABELS: Record<string, string> = {
  MATCHED: "Matched",
  PRICE_VARIANCE: "Price variance",
  QUANTITY_VARIANCE: "Quantity variance",
  UNMATCHED: "Unmatched",
};

export const MATCH_RESULT_TONES: Record<string, StatusPillTone> = {
  MATCHED: "success",
  PRICE_VARIANCE: "warning",
  QUANTITY_VARIANCE: "warning",
  UNMATCHED: "danger",
};

export function matchResultLabel(result: string): string {
  return MATCH_RESULT_LABELS[result] ?? sentenceCase(result);
}

export function matchResultTone(result: string): StatusPillTone {
  return MATCH_RESULT_TONES[result] ?? "default";
}

export const MATCH_RESULT_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "MATCHED", label: "Matched" },
  { value: "PRICE_VARIANCE", label: "Price variance" },
  { value: "QUANTITY_VARIANCE", label: "Quantity variance" },
  { value: "UNMATCHED", label: "Unmatched" },
];

export const INVOICE_LATE_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "false", label: "On time" },
  { value: "true", label: "Late" },
];
