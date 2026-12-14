import {
  compareDecimalStrings,
  isValidUnsignedDecimal,
} from "@/features/ledger/format";

/**
 * Client-side validation for the pick, pack and dispatch forms. The
 * server stays authoritative; these checks mirror its rules so the
 * operator sees the same failures inline instead of after a round
 * trip: a picked quantity may not exceed the allocated quantity, and
 * picking less than allocated needs a short-pick reason (O2C-26).
 */

export function isValidQuantityText(value: string): boolean {
  const text = value.trim();
  return text !== "" && isValidUnsignedDecimal(text, 4);
}

export function isValidPositiveText(value: string): boolean {
  const text = value.trim();
  return isValidQuantityText(text) && compareDecimalStrings(text, "0") > 0;
}

export interface PickDraftLine {
  shipmentLineId: string;
  quantityPicked: string;
  shortPickReason: string;
  barcode: string;
}

/** Error for one pick draft, or null when the line is acceptable. */
export function pickLineError(
  draft: PickDraftLine,
  quantityAllocated: string,
): string | null {
  const picked = draft.quantityPicked.trim();
  if (!isValidQuantityText(picked)) {
    return "PICKED QTY MUST BE 0 OR MORE";
  }
  if (compareDecimalStrings(picked, quantityAllocated) > 0) {
    return "PICKED QTY EXCEEDS ALLOCATED QTY";
  }
  if (
    compareDecimalStrings(picked, quantityAllocated) < 0 &&
    draft.shortPickReason.trim() === ""
  ) {
    return "SHORT-PICK REASON REQUIRED";
  }
  return null;
}

export function isValidWeight(value: string): boolean {
  return isValidPositiveText(value);
}

export function isValidDimension(value: string): boolean {
  const text = value.trim();
  return text === "" || isValidQuantityText(text);
}

export function isValidDispatchDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}
