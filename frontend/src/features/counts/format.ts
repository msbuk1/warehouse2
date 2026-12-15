import type { StatusPillTone } from "@/components/ui/status-pill";
import type { StockCountStatus } from "./api";

export const STOCK_COUNT_STATUSES: { value: StockCountStatus; label: string }[] =
  [
    { value: "DRAFT", label: "DRAFT" },
    { value: "COUNTING", label: "COUNTING" },
    { value: "SUBMITTED", label: "SUBMITTED" },
    { value: "APPROVED", label: "APPROVED" },
    { value: "POSTED", label: "POSTED" },
    { value: "CANCELLED", label: "CANCELLED" },
  ];

const STATUS_TONES: Record<StockCountStatus, StatusPillTone> = {
  DRAFT: "muted",
  COUNTING: "default",
  SUBMITTED: "warning",
  APPROVED: "success",
  POSTED: "success",
  CANCELLED: "danger",
};

export function stockCountStatusTone(status: StockCountStatus): StatusPillTone {
  return STATUS_TONES[status];
}

/** POSTED counts are immutable and done; everything else stays editable-looking. */
export function stockCountStatusDone(status: StockCountStatus): boolean {
  return status === "POSTED";
}

/** Scope summary from the session payload: locations is a list, products null = all. */
export function scopeSummary(session: {
  scope_location_ids: readonly string[];
  scope_product_ids: readonly string[] | null;
}): string {
  const products =
    session.scope_product_ids === null
      ? "ALL PRODUCTS"
      : `${session.scope_product_ids.length} PRODUCTS`;
  return `${session.scope_location_ids.length} LOCATIONS · ${products}`;
}
