import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/**
 * Payment-run vocabulary (feature 24). Statuses are word codes from the
 * backend (PROPOSED -> CONFIRMED / CANCELLED); exception types and
 * allocation sources are humanised for display, never shown raw.
 */

export const PAYMENT_RUN_PAGE_SIZE = 8;

export const PAYMENT_RUN_VIEW_PERMISSION = "accounting:payment:view";
export const PAYMENT_RUN_RUN_PERMISSION = "accounting:payment:run";
export const PAYMENT_RUN_PAY_PERMISSION = "accounting:payment:pay";
export const PAYMENT_RUN_CANCEL_PERMISSION = "accounting:payment:cancel";
export const PAYMENT_RUN_REVERSE_PERMISSION = "purchasing:payment:reverse";

/** Backend requires a non-blank reason; the client floor is 3 chars. */
export const PAYMENT_RUN_REASON_MIN_LENGTH = 3;

const STATUS_TONES: Record<string, StatusPillTone> = {
  PROPOSED: "warning",
  CONFIRMED: "success",
  CANCELLED: "danger",
};

export function paymentRunStatusTone(status: string): StatusPillTone {
  return STATUS_TONES[status] ?? "default";
}

export function paymentRunStatusLabel(status: string, label?: string | null): string {
  return sentenceCase(label ?? status);
}

export const PAYMENT_RUN_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "PROPOSED", label: t("payment-runs.proposed", "Proposed") },
  { value: "CONFIRMED", label: t("payment-runs.confirmed", "Confirmed") },
  { value: "CANCELLED", label: t("common.cancelled", "Cancelled") },
];

export function humaniseCode(value: string): string {
  return sentenceCase(value);
}

const EXCEPTION_LABELS: Record<string, string> = {
  INACTIVE_SUPPLIER: t("payment-runs.inactive-supplier", "Inactive supplier"),
  MISSING_BANK_DETAILS: t("payment-runs.missing-bank-details", "Missing bank details"),
  MISSING_DUE_DATE: t("payment-runs.missing-due-date", "Missing due date"),
  UNSUPPORTED_CURRENCY: t("payment-runs.unsupported-currency", "Unsupported currency"),
  USER_EXCLUDED: t("payment-runs.excluded-by-user", "Excluded by user"),
  UNAPPLIED_DEBIT_NOTE: t("payment-runs.unapplied-debit-note", "Unapplied debit note"),
  UNAPPLIED_CREDIT: t("payment-runs.unapplied-credit", "Unapplied credit"),
  ZERO_NET_SUPPLIER: t("payment-runs.zero-net-supplier", "Zero-net supplier"),
};

export function exceptionTypeLabel(exceptionType: string): string {
  return EXCEPTION_LABELS[exceptionType] ?? humaniseCode(exceptionType);
}

const ALLOCATION_SOURCE_LABELS: Record<string, string> = {
  CASH: t("common.cash", "Cash"),
  PARTY_CREDIT: t("payment-runs.supplier-credit", "Supplier credit"),
  DEBIT_NOTE: t("payment-runs.debit-note", "Debit note"),
};

export function allocationSourceLabel(sourceType: string): string {
  return ALLOCATION_SOURCE_LABELS[sourceType] ?? humaniseCode(sourceType);
}

const STALE_REASON_LABELS: Record<string, string> = {
  invoice_missing: t("payment-runs.invoice-missing", "Invoice missing"),
  invoice_void: t("payment-runs.invoice-void", "Invoice void"),
  supplier_inactive: t("payment-runs.supplier-inactive", "Supplier inactive"),
  open_balance_changed: t("payment-runs.open-balance-changed", "Open balance changed"),
  plan_split_changed: t("payment-runs.plan-split-changed", "Plan split changed"),
  supplier_totals_changed: t("payment-runs.supplier-totals-changed", "Supplier totals changed"),
};

export function staleReasonLabel(reason: string): string {
  return STALE_REASON_LABELS[reason] ?? humaniseCode(reason);
}
