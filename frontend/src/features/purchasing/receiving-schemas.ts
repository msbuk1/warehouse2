import {
  addDecimalStrings,
  compareDecimalStrings,
  decimalEquals,
} from "@/features/ledger/format";
import { subtractDecimalStrings } from "@/features/inventory/format";
import { lineNetAmount, multiplyDecimalStrings } from "./schemas";
import type { PurchaseOrderLineOut } from "./api";

/**
 * Receiving maths (feature 10) on decimal strings only — never floats.
 * Mirrors the server tolerance rule (P2P-11): cumulative received may
 * exceed `ordered - closed_short` by
 * `max(percent x that quantity, absolute quantity)` before a QUANTITY
 * discrepancy is raised. The receipt still posts either way.
 */

export interface OverReceiptTolerance {
  /** Percent string from company settings, e.g. "5.0000" (may be ""). */
  percent: string;
  /** Absolute quantity string from company settings, e.g. "2.0000". */
  quantity: string;
}

/** Open quantity on a PO line: ordered - received - closed short. */
export function openQuantity(line: PurchaseOrderLineOut): string {
  return subtractDecimalStrings(
    subtractDecimalStrings(line.quantity, line.quantity_received),
    line.quantity_closed,
  );
}

export function hasOpenQuantity(line: PurchaseOrderLineOut): boolean {
  return compareDecimalStrings(openQuantity(line), "0") > 0;
}

/** Ordered quantity after closed-short deductions (server `effective_ordered`). */
export function effectiveOrderedQuantity(line: PurchaseOrderLineOut): string {
  return subtractDecimalStrings(line.quantity, line.quantity_closed);
}

/** Allowed excess over the effective ordered quantity before a discrepancy. */
export function allowedExcess(
  effectiveOrdered: string,
  tolerance: OverReceiptTolerance,
): string {
  const percent = tolerance.percent.trim() || "0";
  const absolute = tolerance.quantity.trim() || "0";
  const percentPart = multiplyDecimalStrings(
    multiplyDecimalStrings(effectiveOrdered, percent),
    "0.01",
  );
  return compareDecimalStrings(percentPart, absolute) >= 0
    ? percentPart
    : absolute;
}

/** Cumulative received total that still posts without a QUANTITY discrepancy. */
export function maxReceivedWithoutDiscrepancy(
  line: PurchaseOrderLineOut,
  tolerance: OverReceiptTolerance,
): string {
  const effective = effectiveOrderedQuantity(line);
  return addDecimalStrings(effective, allowedExcess(effective, tolerance));
}

/**
 * Headroom left before a QUANTITY discrepancy, measured from what has
 * already been received. Negative once the line is already over tolerance.
 */
export function toleranceHeadroom(
  line: PurchaseOrderLineOut,
  tolerance: OverReceiptTolerance,
): string {
  return subtractDecimalStrings(
    maxReceivedWithoutDiscrepancy(line, tolerance),
    line.quantity_received,
  );
}

/**
 * True when receiving `additional` more on this line would post outside
 * tolerance (and therefore raise a QUANTITY discrepancy, never a block).
 */
export function exceedsTolerance(
  line: PurchaseOrderLineOut,
  additional: string,
  tolerance: OverReceiptTolerance,
): boolean {
  const entered = additional.trim();
  if (entered === "") {
    return false;
  }
  const totalAfter = addDecimalStrings(line.quantity_received, entered);
  return compareDecimalStrings(
    totalAfter,
    maxReceivedWithoutDiscrepancy(line, tolerance),
  ) > 0;
}

/**
 * The PO-line expected receipt cost: snapshot unit cost net of the line
 * discount %, rounded half-up to 2dp like the server (P2P-16).
 */
export function expectedReceiptUnitCost(line: PurchaseOrderLineOut): string {
  return lineNetAmount("1", line.unit_cost, line.discount_percent);
}

/** True when a recorded cost was entered and differs from the PO cost. */
export function hasPriceVariance(line: PurchaseOrderLineOut, recorded: string): boolean {
  const text = recorded.trim();
  if (text === "") {
    return false;
  }
  return !decimalEquals(text, expectedReceiptUnitCost(line));
}
