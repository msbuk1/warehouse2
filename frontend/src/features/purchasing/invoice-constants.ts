import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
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
  RECORDED: t("purchasing.recorded", "Recorded"),
  PARTIALLY_PAID: t("purchasing.partly-paid", "Partly paid"),
  PAID: t("purchasing.paid", "Paid"),
  VOID: t("purchasing.void", "Void"),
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
  { value: "", label: t("common.all", "All") },
  { value: "RECORDED", label: t("purchasing.recorded", "Recorded") },
  { value: "PARTIALLY_PAID", label: t("purchasing.partly-paid", "Partly paid") },
  { value: "PAID", label: t("purchasing.paid", "Paid") },
  { value: "VOID", label: t("purchasing.void", "Void") },
];

export const MATCH_RESULT_LABELS: Record<string, string> = {
  MATCHED: t("purchasing.matched", "Matched"),
  PRICE_VARIANCE: t("purchasing.price-variance", "Price variance"),
  QUANTITY_VARIANCE: t("purchasing.quantity-variance", "Quantity variance"),
  UNMATCHED: t("purchasing.unmatched", "Unmatched"),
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
  { value: "", label: t("common.all", "All") },
  { value: "MATCHED", label: t("purchasing.matched", "Matched") },
  { value: "PRICE_VARIANCE", label: t("purchasing.price-variance", "Price variance") },
  { value: "QUANTITY_VARIANCE", label: t("purchasing.quantity-variance", "Quantity variance") },
  { value: "UNMATCHED", label: t("purchasing.unmatched", "Unmatched") },
];

export const INVOICE_LATE_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "false", label: t("purchasing.on-time", "On time") },
  { value: "true", label: t("purchasing.late", "Late") },
];
