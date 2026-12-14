import type { StatusPillTone } from "@/components/ui/status-pill";
import type { SalesOrderLineOut } from "@/features/sales/api";
import { compareDecimalStrings } from "@/features/ledger/format";
import { subtractDecimalStrings } from "@/features/inventory/format";

/**
 * Fulfilment vocabulary (feature 16). Permission scopes mirror the
 * fulfilment routes exactly: allocations
 * `sales:allocation:view/allocate/release`, shipments
 * `sales:shipment:create/view`, pick and pack `warehouse:pick:execute`
 * (the packages route declares the same pick scope), dispatch
 * `warehouse:ship:dispatch`. The package-label PDF route declares
 * `sales:shipment:view`.
 */

export const ALLOCATION_VIEW_PERMISSION = "sales:allocation:view";
export const ALLOCATION_ALLOCATE_PERMISSION = "sales:allocation:allocate";
export const ALLOCATION_RELEASE_PERMISSION = "sales:allocation:release";
export const SHIPMENT_CREATE_PERMISSION = "sales:shipment:create";
export const SHIPMENT_VIEW_PERMISSION = "sales:shipment:view";
export const PICK_EXECUTE_PERMISSION = "warehouse:pick:execute";
export const SHIP_DISPATCH_PERMISSION = "warehouse:ship:dispatch";

export const SHIPMENT_PAGE_SIZE = 8;

/** Sales-order statuses that can allocate / create shipments (30/40). */
export const ALLOCATABLE_STATUSES: readonly number[] = [30, 40];

export type ShipmentStatus = "PACKED" | "DISPATCHED";

export function shipmentStatusLabel(status: string): string {
  return status.toUpperCase();
}

export function shipmentStatusTone(status: string): StatusPillTone {
  return status === "DISPATCHED" ? "success" : "warning";
}

export const SHIPMENT_STATUS_FILTERS = [
  { value: "", label: "ALL" },
  { value: "PACKED", label: "PACKED" },
  { value: "DISPATCHED", label: "DISPATCHED" },
];

/** Derived line allocation state (O2C-21), mirroring the backend. */
export function derivedLineAllocationState(line: SalesOrderLineOut): string {
  const outstanding = lineOutstanding(line);
  if (compareDecimalStrings(line.quantity_allocated, "0") <= 0) {
    return "unallocated";
  }
  if (compareDecimalStrings(outstanding, "0") <= 0) {
    return "unallocated";
  }
  if (compareDecimalStrings(line.quantity_allocated, outstanding) >= 0) {
    return "fully allocated";
  }
  return "partially allocated";
}

/** Ordered − fulfilled − closed, in entered (sales-UoM) units. */
export function lineOutstanding(line: SalesOrderLineOut): string {
  return subtractDecimalStrings(
    subtractDecimalStrings(line.quantity, line.quantity_fulfilled),
    line.quantity_closed,
  );
}

/** Outstanding − allocated (entered units); > 0 means a shortfall. */
export function lineShortfall(line: SalesOrderLineOut): string {
  return subtractDecimalStrings(lineOutstanding(line), line.quantity_allocated);
}

export function allocationStateLabel(state: string | null | undefined): string {
  if (!state) return "—";
  return state.replace(/_/g, " ").toUpperCase();
}

export function allocationStateTone(state: string): StatusPillTone {
  if (state === "ACTIVE") return "default";
  if (state === "FULFILLED") return "success";
  if (state === "RELEASED") return "muted";
  return "default";
}
