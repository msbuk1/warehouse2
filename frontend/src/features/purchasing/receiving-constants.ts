import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";

/**
 * Goods-receipt vocabulary (feature 10). Receipt statuses: 30 Posted,
 * 99 Reversed. Discrepancy types are server-raised QUANTITY/PRICE plus
 * the manual CONDITION/WRONG_ITEM a receiver can flag on entry (P2P-14);
 * the only discrepancy status is OPEN (informational, read-only list).
 */

export const GOODS_RECEIPT_PAGE_SIZE = 8;

export const RECEIPT_VIEW_PERMISSION = "purchasing:receipt:view";
export const RECEIPT_CREATE_PERMISSION = "purchasing:receipt:create";
export const RECEIPT_REVERSE_PERMISSION = "purchasing:receipt:reverse";

/** PO statuses a receipt may be posted against (P2P-09). */
export const RECEIVABLE_PO_STATUSES: readonly number[] = [30, 40];

export const GRN_STATUS_LABELS: Record<number, string> = {
  30: t("common.posted", "Posted"),
  99: t("common.reversed", "Reversed"),
};

export const GRN_STATUS_TONES: Record<number, StatusPillTone> = {
  30: "success",
  99: "danger",
};

export function grnStatusLabel(status: number): string {
  return GRN_STATUS_LABELS[status] ?? String(status);
}

export function grnStatusTone(status: number): StatusPillTone {
  return GRN_STATUS_TONES[status] ?? "default";
}

export const GRN_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "30", label: t("common.posted", "Posted") },
  { value: "99", label: t("common.reversed", "Reversed") },
];

export type DiscrepancyTypeCode = "QUANTITY" | "PRICE" | "CONDITION" | "WRONG_ITEM";

export const DISCREPANCY_TYPE_LABELS: Record<string, string> = {
  QUANTITY: t("common.quantity", "Quantity"),
  PRICE: t("purchasing.price", "Price"),
  CONDITION: t("purchasing.condition", "Condition"),
  WRONG_ITEM: t("purchasing.wrong-item", "Wrong item"),
};

export const DISCREPANCY_TYPE_TONES: Record<string, StatusPillTone> = {
  QUANTITY: "warning",
  PRICE: "warning",
  CONDITION: "danger",
  WRONG_ITEM: "danger",
};

export function discrepancyTypeLabel(type: string): string {
  return DISCREPANCY_TYPE_LABELS[type] ?? type;
}

export function discrepancyTypeTone(type: string): StatusPillTone {
  return DISCREPANCY_TYPE_TONES[type] ?? "default";
}

export const DISCREPANCY_TYPE_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "QUANTITY", label: t("common.quantity", "Quantity") },
  { value: "PRICE", label: t("purchasing.price", "Price") },
  { value: "CONDITION", label: t("purchasing.condition", "Condition") },
  { value: "WRONG_ITEM", label: t("purchasing.wrong-item", "Wrong item") },
];

export const DISCREPANCY_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "OPEN", label: t("common.open", "Open") },
];

/** Manual discrepancy choices offered on GRN entry (never QUANTITY/PRICE). */
export const MANUAL_DISCREPANCY_OPTIONS: Array<{
  value: string;
  label: string;
}> = [
  { value: "", label: t("common.none", "None") },
  { value: "CONDITION", label: t("purchasing.condition", "Condition") },
  { value: "WRONG_ITEM", label: t("purchasing.wrong-item", "Wrong item") },
];
