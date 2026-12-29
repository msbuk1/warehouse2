import type { StatusPillTone } from "@/components/ui/status-pill";
import type { SalesOrderLineOut } from "@/features/sales/api";
import {
  compareDecimalStrings,
  decimalPlaces,
  normalizeDecimalText,
  sumDecimalStrings,
} from "@/features/ledger/format";
import { subtractDecimalStrings } from "@/features/inventory/format";
import { t } from "@/lib/labels";
import { codeLabel, sentenceCase } from "@/lib/wording";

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
  return codeLabel(status);
}

export function shipmentStatusTone(status: string): StatusPillTone {
  return status === "DISPATCHED" ? "success" : "warning";
}

export const SHIPMENT_STATUS_FILTERS = [
  { value: "", label: t("common.all", "All") },
  { value: "PACKED", label: t("fulfilment.packed", "Packed") },
  { value: "DISPATCHED", label: t("fulfilment.dispatched", "Dispatched") },
];

/**
 * Derived line allocation state (O2C-21), mirroring the backend, with the
 * feature 46 slice 1 frontend fix: the backend still derives "unallocated"
 * whenever outstanding reaches zero, so a fully fulfilled line read as
 * unallocated. Here a line with nothing outstanding is "fulfilled" when any
 * quantity was fulfilled, or "closed" when it was closed short without
 * fulfilment — never "unallocated".
 */
export function derivedLineAllocationState(line: SalesOrderLineOut): string {
  const outstanding = lineOutstanding(line);
  if (compareDecimalStrings(outstanding, "0") <= 0) {
    return compareDecimalStrings(line.quantity_fulfilled, "0") > 0
      ? "fulfilled"
      : "closed";
  }
  if (compareDecimalStrings(line.quantity_allocated, "0") <= 0) {
    return "unallocated";
  }
  if (compareDecimalStrings(line.quantity_allocated, outstanding) >= 0) {
    return "fully allocated";
  }
  return "partially allocated";
}

const LINE_ALLOCATION_STATE_TONES: Record<string, StatusPillTone> = {
  "fully allocated": "default",
  fulfilled: "success",
  "partially allocated": "warning",
  unallocated: "muted",
  closed: "muted",
};

/** Status pill tone for a derived line allocation state. */
export function derivedLineAllocationStateTone(
  state: string,
): StatusPillTone {
  return LINE_ALLOCATION_STATE_TONES[state] ?? "default";
}

export interface OrderAllocationVerdict {
  fullyAllocated: number;
  partlyAllocated: number;
  short: number;
  shortfall: string;
}

/**
 * Order-level allocation verdict (ATP-01). Lines with no shortfall are fully
 * allocated (including fulfilled and closed lines); a short line with some
 * stock reserved is partly allocated; a short line with nothing reserved is
 * short. The shortfall total sums the positive line shortfalls — the same
 * figures the line table shows.
 */
export function orderAllocationVerdict(
  lines: readonly SalesOrderLineOut[],
): OrderAllocationVerdict {
  let fullyAllocated = 0;
  let partlyAllocated = 0;
  let short = 0;
  const shortfalls: string[] = [];
  for (const line of lines) {
    const shortfall = lineShortfall(line);
    if (compareDecimalStrings(shortfall, "0") > 0) {
      shortfalls.push(shortfall);
      if (compareDecimalStrings(line.quantity_allocated, "0") > 0) {
        partlyAllocated += 1;
      } else {
        short += 1;
      }
    } else {
      fullyAllocated += 1;
    }
  }
  return {
    fullyAllocated,
    partlyAllocated,
    short,
    shortfall: sumDecimalStrings(shortfalls),
  };
}

function scaledDecimal(value: string, scale: number): bigint {
  const text = normalizeDecimalText(value);
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [integerRaw = "0", fractionRaw = ""] = unsigned.split(".");
  const digits = `${integerRaw}${fractionRaw.padEnd(scale, "0")}`.replace(
    /^0+(?=\d)/,
    "",
  );
  const scaled = BigInt(digits === "" ? "0" : digits);
  return negative ? -scaled : scaled;
}

/**
 * Share of a line's outstanding quantity that is allocated, as a whole
 * percent 0–100 for the thin progress bar. String/BigInt maths only; lines
 * with nothing outstanding read 100, over-allocation clamps to 100.
 */
export function lineAllocationPercent(line: SalesOrderLineOut): number {
  const outstanding = lineOutstanding(line);
  if (compareDecimalStrings(outstanding, "0") <= 0) {
    return 100;
  }
  if (compareDecimalStrings(line.quantity_allocated, "0") <= 0) {
    return 0;
  }
  const scale = Math.max(
    decimalPlaces(outstanding),
    decimalPlaces(line.quantity_allocated),
  );
  const outstandingInt = scaledDecimal(outstanding, scale);
  if (outstandingInt <= 0n) {
    return 100;
  }
  const allocatedInt = scaledDecimal(line.quantity_allocated, scale);
  if (allocatedInt <= 0n) {
    return 0;
  }
  if (allocatedInt >= outstandingInt) {
    return 100;
  }
  // Whole percent for the CSS width; the BigInt division does the maths.
  return Number((allocatedInt * 100n) / outstandingInt);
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
  return sentenceCase(state);
}

export function allocationStateTone(state: string): StatusPillTone {
  if (state === "ACTIVE") return "default";
  if (state === "FULFILLED") return "success";
  if (state === "RELEASED") return "muted";
  return "default";
}
