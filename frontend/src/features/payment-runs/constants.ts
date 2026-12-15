import type { StatusPillTone } from "@/components/ui/status-pill";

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
  return (label ?? status).replaceAll("_", " ").toUpperCase();
}

export const PAYMENT_RUN_STATUS_FILTER_OPTIONS = [
  { value: "", label: "ALL" },
  { value: "PROPOSED", label: "PROPOSED" },
  { value: "CONFIRMED", label: "CONFIRMED" },
  { value: "CANCELLED", label: "CANCELLED" },
];

export function humaniseCode(value: string): string {
  return value.replaceAll("_", " ").toUpperCase();
}

const EXCEPTION_LABELS: Record<string, string> = {
  INACTIVE_SUPPLIER: "INACTIVE SUPPLIER",
  MISSING_BANK_DETAILS: "MISSING BANK DETAILS",
  MISSING_DUE_DATE: "MISSING DUE DATE",
  UNSUPPORTED_CURRENCY: "UNSUPPORTED CURRENCY",
  USER_EXCLUDED: "EXCLUDED BY USER",
  UNAPPLIED_DEBIT_NOTE: "UNAPPLIED DEBIT NOTE",
  UNAPPLIED_CREDIT: "UNAPPLIED CREDIT",
  ZERO_NET_SUPPLIER: "ZERO-NET SUPPLIER",
};

export function exceptionTypeLabel(exceptionType: string): string {
  return EXCEPTION_LABELS[exceptionType] ?? humaniseCode(exceptionType);
}

const ALLOCATION_SOURCE_LABELS: Record<string, string> = {
  CASH: "CASH",
  PARTY_CREDIT: "SUPPLIER CREDIT",
  DEBIT_NOTE: "DEBIT NOTE",
};

export function allocationSourceLabel(sourceType: string): string {
  return ALLOCATION_SOURCE_LABELS[sourceType] ?? humaniseCode(sourceType);
}

const STALE_REASON_LABELS: Record<string, string> = {
  invoice_missing: "INVOICE MISSING",
  invoice_void: "INVOICE VOID",
  supplier_inactive: "SUPPLIER INACTIVE",
  open_balance_changed: "OPEN BALANCE CHANGED",
  plan_split_changed: "PLAN SPLIT CHANGED",
  supplier_totals_changed: "SUPPLIER TOTALS CHANGED",
};

export function staleReasonLabel(reason: string): string {
  return STALE_REASON_LABELS[reason] ?? humaniseCode(reason);
}
