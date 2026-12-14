import type { StatusPillTone } from "@/components/ui/status-pill";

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
  RECORDED: "RECORDED",
  PARTIALLY_PAID: "PARTLY PAID",
  PAID: "PAID",
  VOID: "VOID",
};

export const INVOICE_STATUS_TONES: Record<string, StatusPillTone> = {
  RECORDED: "default",
  PARTIALLY_PAID: "warning",
  PAID: "success",
  VOID: "danger",
};

export function invoiceStatusLabel(status: string): string {
  return INVOICE_STATUS_LABELS[status] ?? status.replaceAll("_", " ").toUpperCase();
}

export function invoiceStatusTone(status: string): StatusPillTone {
  return INVOICE_STATUS_TONES[status] ?? "default";
}

export const INVOICE_STATUS_FILTER_OPTIONS = [
  { value: "", label: "ALL" },
  { value: "RECORDED", label: "RECORDED" },
  { value: "PARTIALLY_PAID", label: "PARTLY PAID" },
  { value: "PAID", label: "PAID" },
  { value: "VOID", label: "VOID" },
];

export const MATCH_RESULT_LABELS: Record<string, string> = {
  MATCHED: "MATCHED",
  PRICE_VARIANCE: "PRICE VARIANCE",
  QUANTITY_VARIANCE: "QUANTITY VARIANCE",
  UNMATCHED: "UNMATCHED",
};

export const MATCH_RESULT_TONES: Record<string, StatusPillTone> = {
  MATCHED: "success",
  PRICE_VARIANCE: "warning",
  QUANTITY_VARIANCE: "warning",
  UNMATCHED: "danger",
};

export function matchResultLabel(result: string): string {
  return MATCH_RESULT_LABELS[result] ?? result.replaceAll("_", " ").toUpperCase();
}

export function matchResultTone(result: string): StatusPillTone {
  return MATCH_RESULT_TONES[result] ?? "default";
}

export const MATCH_RESULT_FILTER_OPTIONS = [
  { value: "", label: "ALL" },
  { value: "MATCHED", label: "MATCHED" },
  { value: "PRICE_VARIANCE", label: "PRICE VARIANCE" },
  { value: "QUANTITY_VARIANCE", label: "QUANTITY VARIANCE" },
  { value: "UNMATCHED", label: "UNMATCHED" },
];

export const INVOICE_LATE_FILTER_OPTIONS = [
  { value: "", label: "ALL" },
  { value: "false", label: "ON TIME" },
  { value: "true", label: "LATE" },
];
