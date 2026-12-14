import type { StatusPillTone } from "@/components/ui/status-pill";

/**
 * Sales-order vocabulary (feature 15). Status codes are shared with
 * purchase orders (X-25): 10 Planned, 20 Entered, 30 Acknowledged,
 * 40 Allocated, 50 Packing (reserved), 60 Shipped, 70 Invoiced,
 * 90 Closed, 99 Cancelled. Labels mirror the backend `STATUS_LABELS`
 * and DESIGN.md's sales-order workflow.
 */

export const SALES_ORDER_PAGE_SIZE = 8;

export const SO_VIEW_PERMISSION = "sales:order:view";
export const SO_CREATE_PERMISSION = "sales:order:create";
export const SO_EDIT_PERMISSION = "sales:order:edit";
export const SO_ACKNOWLEDGE_PERMISSION = "sales:order:acknowledge";
export const SO_CANCEL_PERMISSION = "sales:order:cancel";
export const SO_CLOSE_PERMISSION = "sales:order:close";
export const SO_CREDIT_OVERRIDE_PERMISSION = "sales:credit:override";
export const CUSTOMER_HOLD_PERMISSION = "partners:customer:hold";
export const DIMENSION_OVERRIDE_PERMISSION = "accounting:dimension:override";

export type SalesOrderStatus = 10 | 20 | 30 | 40 | 50 | 60 | 70 | 90 | 99;

export const STATUS_LABELS: Record<number, string> = {
  10: "PLANNED",
  20: "ENTERED",
  30: "ACKNOWLEDGED",
  40: "ALLOCATED",
  50: "PACKING",
  60: "SHIPPED",
  70: "INVOICED",
  90: "CLOSED",
  99: "CANCELLED",
};

export const STATUS_TONES: Record<number, StatusPillTone> = {
  10: "muted",
  20: "muted",
  30: "default",
  40: "warning",
  50: "warning",
  60: "warning",
  70: "success",
  90: "muted",
  99: "danger",
};

/** 10/20 stay editable on this screen; 30 Acknowledged renders read-only
 * (the backend still guard-edits at 30, but feature 15's UI locks it). */
export const EDITABLE_STATUSES: readonly number[] = [10, 20];

/** Cancel is open from 10/20/30 before shipment (backend rule). */
export const CANCELLABLE_STATUSES: readonly number[] = [10, 20, 30];

/** Close-short is open at 30/40 (backend _CLOSABLE_STATUSES). */
export const CLOSABLE_STATUSES: readonly number[] = [30, 40];

export function statusLabel(status: number): string {
  return STATUS_LABELS[status] ?? String(status);
}

export function statusTone(status: number): StatusPillTone {
  return STATUS_TONES[status] ?? "default";
}

export interface WorkflowStatusStep {
  status: SalesOrderStatus;
  label: string;
}

/** Canonical sales-order workflow order (DESIGN.md documents). */
export const WORKFLOW_STEPS: WorkflowStatusStep[] = [
  { status: 10, label: "PLANNED" },
  { status: 20, label: "ENTERED" },
  { status: 30, label: "ACKNOWLEDGED" },
  { status: 40, label: "ALLOCATED" },
  { status: 60, label: "SHIPPED" },
  { status: 70, label: "INVOICED" },
  { status: 90, label: "CLOSED" },
];

export const STATUS_FILTER_OPTIONS = [
  { value: "", label: "ALL" },
  { value: "10", label: "PLANNED" },
  { value: "20", label: "ENTERED" },
  { value: "30", label: "ACKNOWLEDGED" },
  { value: "40", label: "ALLOCATED" },
  { value: "60", label: "SHIPPED" },
  { value: "70", label: "INVOICED" },
  { value: "90", label: "CLOSED" },
  { value: "99", label: "CANCELLED" },
];

/** Product type codes whose lines never allocate or ship (GLD-08). */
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

export const LINE_FULFILMENT_LABELS: Record<string, string> = {
  unfulfilled: "UNFULFILLED",
  allocated: "ALLOCATED",
  shipped: "SHIPPED",
  "service-completed": "SERVICE COMPLETED",
  invoiced: "INVOICED",
};

export function lineFulfilmentLabel(status: string | null | undefined): string {
  if (!status) {
    return "UNFULFILLED";
  }
  return LINE_FULFILMENT_LABELS[status] ?? status.replace(/-/g, " ").toUpperCase();
}
