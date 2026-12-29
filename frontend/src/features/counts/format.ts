import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import type { StockCountStatus } from "./api";

export const STOCK_COUNT_STATUSES: { value: StockCountStatus; label: string }[] =
  [
    { value: "DRAFT", label: t("counts.draft", "Draft") },
    { value: "COUNTING", label: t("counts.counting", "Counting") },
    { value: "SUBMITTED", label: t("counts.submitted", "Submitted") },
    { value: "APPROVED", label: t("common.approved", "Approved") },
    { value: "POSTED", label: t("common.posted", "Posted") },
    { value: "CANCELLED", label: t("common.cancelled", "Cancelled") },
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
      ? t("common.all-products", "All products")
      : t("counts.product-count", "{count} products", { count: session.scope_product_ids.length });
  return t(
    "counts.scope-location-ids-locations-products",
    "{scopeLocationIds} locations · {products}",
    { scopeLocationIds: session.scope_location_ids.length, products },
  );
}
