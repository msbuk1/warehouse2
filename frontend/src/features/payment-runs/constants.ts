import type { StatusPillTone } from "@/components/ui/status-pill";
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
  { value: "", label: "All" },
  { value: "PROPOSED", label: "Proposed" },
  { value: "CONFIRMED", label: "Confirmed" },
  { value: "CANCELLED", label: "Cancelled" },
];

export function humaniseCode(value: string): string {
  return sentenceCase(value);
}

const EXCEPTION_LABELS: Record<string, string> = {
  INACTIVE_SUPPLIER: "Inactive supplier",
  MISSING_BANK_DETAILS: "Missing bank details",
  MISSING_DUE_DATE: "Missing due date",
  UNSUPPORTED_CURRENCY: "Unsupported currency",
  USER_EXCLUDED: "Excluded by user",
  UNAPPLIED_DEBIT_NOTE: "Unapplied debit note",
  UNAPPLIED_CREDIT: "Unapplied credit",
  ZERO_NET_SUPPLIER: "Zero-net supplier",
};

export function exceptionTypeLabel(exceptionType: string): string {
  return EXCEPTION_LABELS[exceptionType] ?? humaniseCode(exceptionType);
}

const ALLOCATION_SOURCE_LABELS: Record<string, string> = {
  CASH: "Cash",
  PARTY_CREDIT: "Supplier credit",
  DEBIT_NOTE: "Debit note",
};

export function allocationSourceLabel(sourceType: string): string {
  return ALLOCATION_SOURCE_LABELS[sourceType] ?? humaniseCode(sourceType);
}

const STALE_REASON_LABELS: Record<string, string> = {
  invoice_missing: "Invoice missing",
  invoice_void: "Invoice void",
  supplier_inactive: "Supplier inactive",
  open_balance_changed: "Open balance changed",
  plan_split_changed: "Plan split changed",
  supplier_totals_changed: "Supplier totals changed",
};

export function staleReasonLabel(reason: string): string {
  return STALE_REASON_LABELS[reason] ?? humaniseCode(reason);
}
