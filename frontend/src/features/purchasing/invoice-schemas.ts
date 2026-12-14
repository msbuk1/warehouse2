import {
  absDifferenceDecimal,
  compareDecimalStrings,
} from "@/features/ledger/format";
import { subtractDecimalStrings } from "@/features/inventory/format";
import type { PurchaseOrderLineOut } from "./api";
import { isStockTypeCode } from "./constants";
import { expectedReceiptUnitCost } from "./receiving-schemas";
import { multiplyDecimalStrings } from "./schemas";

/**
 * Invoicing maths (feature 11) on decimal strings only — never floats.
 * Mirrors the server caps (P2P-17/R2R-24): a stock line may invoice at
 * most received − already invoiced; a non-stock line at most
 * ordered − closed short − already invoiced. Above the cap the server
 * rejects outright, so the entry screen blocks it client-side too. The
 * price comparison mirrors the server tolerance rule: a difference
 * beyond `invoice_price_tolerance_percent` of the expected cost flags
 * PRICE_VARIANCE but never blocks posting.
 */

function invoicedOf(line: PurchaseOrderLineOut): string {
  return line.quantity_invoiced ?? "0";
}

/** Quantity still invoiceable on this PO line under the server cap. */
export function remainingInvoiceableQuantity(
  line: PurchaseOrderLineOut,
): string {
  const invoiced = invoicedOf(line);
  const remaining = isStockTypeCode(line.product_type_code)
    ? subtractDecimalStrings(line.quantity_received, invoiced)
    : subtractDecimalStrings(
        subtractDecimalStrings(line.quantity, line.quantity_closed),
        invoiced,
      );
  return compareDecimalStrings(remaining, "0") < 0 ? "0" : remaining;
}

/** True when `additional` takes the cumulative invoiced total over the cap. */
export function exceedsInvoiceCap(
  line: PurchaseOrderLineOut,
  additional: string,
): boolean {
  const entered = additional.trim();
  if (entered === "") {
    return false;
  }
  return compareDecimalStrings(entered, remainingInvoiceableQuantity(line)) > 0;
}

/**
 * Expected (comparator) unit cost: the linked GRN line's recorded receipt
 * cost when one is picked, else the PO discounted snapshot cost.
 */
export function expectedInvoiceUnitCost(
  line: PurchaseOrderLineOut,
  grnUnitCost?: string | null,
): string {
  return grnUnitCost ? grnUnitCost : expectedReceiptUnitCost(line);
}

/**
 * True when the invoiced cost differs from the expected cost by more than
 * the tolerance percent of the expected cost (server match rule). The
 * result flags PRICE_VARIANCE; it never blocks the invoice.
 */
export function priceVarianceBeyondTolerance(
  expected: string,
  invoiced: string,
  tolerancePercent: string,
): boolean {
  const entered = invoiced.trim();
  if (entered === "") {
    return false;
  }
  const percent = tolerancePercent.trim() || "0";
  const allowed = multiplyDecimalStrings(
    multiplyDecimalStrings(expected, percent),
    "0.01",
  );
  return compareDecimalStrings(absDifferenceDecimal(expected, entered), allowed) > 0;
}
