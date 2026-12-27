import type { StatusPillTone } from "@/components/ui/status-pill";
import { sentenceCase } from "@/lib/wording";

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
  10: "Planned",
  20: "Entered",
  30: "Acknowledged",
  40: "Allocated",
  50: "Packing",
  60: "Shipped",
  70: "Invoiced",
  90: "Closed",
  99: "Cancelled",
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

/**
 * The billing address can still be updated here, including at 60 Shipped
 * (CDA-06, backend _BILLING_ADDRESS_STATUSES).
 */
export const BILLING_ADDRESS_STATUSES: readonly number[] = [
  10, 20, 30, 40, 50, 60,
];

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
  { status: 10, label: "Planned" },
  { status: 20, label: "Entered" },
  { status: 30, label: "Acknowledged" },
  { status: 40, label: "Allocated" },
  { status: 60, label: "Shipped" },
  { status: 70, label: "Invoiced" },
  { status: 90, label: "Closed" },
];

export const STATUS_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "10", label: "Planned" },
  { value: "20", label: "Entered" },
  { value: "30", label: "Acknowledged" },
  { value: "40", label: "Allocated" },
  { value: "60", label: "Shipped" },
  { value: "70", label: "Invoiced" },
  { value: "90", label: "Closed" },
  { value: "99", label: "Cancelled" },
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
  unfulfilled: "Unfulfilled",
  allocated: "Allocated",
  shipped: "Shipped",
  "service-completed": "Service completed",
  invoiced: "Invoiced",
};

export function lineFulfilmentLabel(status: string | null | undefined): string {
  if (!status) {
    return "Unfulfilled";
  }
  return LINE_FULFILMENT_LABELS[status] ?? sentenceCase(status.replace(/-/g, " ").toUpperCase());
}
