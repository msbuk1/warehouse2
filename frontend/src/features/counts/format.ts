import type { StatusPillTone } from "@/components/ui/status-pill";
import type { StockCountStatus } from "./api";

export const STOCK_COUNT_STATUSES: { value: StockCountStatus; label: string }[] =
  [
    { value: "DRAFT", label: "Draft" },
    { value: "COUNTING", label: "Counting" },
    { value: "SUBMITTED", label: "Submitted" },
    { value: "APPROVED", label: "Approved" },
    { value: "POSTED", label: "Posted" },
    { value: "CANCELLED", label: "Cancelled" },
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
      ? "All products"
      : `${session.scope_product_ids.length} products`;
  return `${session.scope_location_ids.length} locations · ${products}`;
}
