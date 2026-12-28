import type { StatusPillTone } from "@/components/ui/status-pill";

/**
 * Purchase-order vocabulary (feature 09). Status codes are shared with
 * sales orders (X-25): 10 Planned, 20 Entered, 30 Confirmed, 40 Partially
 * Received, 50 Received, 90 Closed, 99 Cancelled. Labels mirror the
 * prototype pills; the workflow strip follows the same order.
 */

export const PURCHASE_ORDER_PAGE_SIZE = 8;

export const PO_VIEW_PERMISSION = "purchasing:order:view";
export const PO_CREATE_PERMISSION = "purchasing:order:create";
export const PO_EDIT_PERMISSION = "purchasing:order:edit";
export const PO_CONFIRM_PERMISSION = "purchasing:order:confirm";
export const PO_CANCEL_PERMISSION = "purchasing:order:cancel";
export const PO_CLOSE_PERMISSION = "purchasing:order:close";

export type PurchaseOrderStatus = 10 | 20 | 30 | 40 | 50 | 90 | 99;

export const STATUS_LABELS: Record<number, string> = {
  10: "Planned",
  20: "Entered",
  30: "Confirmed",
  40: "Partly received",
  50: "Received",
  90: "Closed",
  99: "Cancelled",
};

export const STATUS_TONES: Record<number, StatusPillTone> = {
  10: "muted",
  20: "muted",
  30: "default",
  40: "warning",
  50: "success",
  90: "muted",
  99: "danger",
};

/** 10/20/30 stay editable; from 40 onward the order is read-only (P2P-02). */
export const EDITABLE_STATUSES: readonly number[] = [10, 20, 30];

/** PRINT is available once confirmed and stays for received/closed (not 99). */
export const PRINT_STATUSES: readonly number[] = [30, 40, 50, 90];

export function statusLabel(status: number): string {
  return STATUS_LABELS[status] ?? String(status);
}

export function statusTone(status: number): StatusPillTone {
  return STATUS_TONES[status] ?? "default";
}

export interface WorkflowStatusStep {
  status: PurchaseOrderStatus;
  label: string;
}

/** Canonical PO workflow order (DESIGN.md documents). */
export const WORKFLOW_STEPS: WorkflowStatusStep[] = [
  { status: 10, label: "Planned" },
  { status: 20, label: "Entered" },
  { status: 30, label: "Confirmed" },
  { status: 40, label: "Partly received" },
  { status: 50, label: "Received" },
  { status: 90, label: "Closed" },
];

export const STATUS_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "10", label: "Planned" },
  { value: "20", label: "Entered" },
  { value: "30", label: "Confirmed" },
  { value: "40", label: "Partly received" },
  { value: "50", label: "Received" },
  { value: "90", label: "Closed" },
  { value: "99", label: "Cancelled" },
];

/** Product type codes whose lines never touch on-order quantities. */
export const NON_STOCK_PRODUCT_TYPE_CODES: ReadonlySet<string> = new Set([
  "SERVICE",
  "CHARGE",
]);

export function isStockTypeCode(typeCode: string | null | undefined): boolean {
  if (!typeCode) {
    return false;
  }
  return !NON_STOCK_PRODUCT_TYPE_CODES.has(typeCode.toUpperCase());
}
