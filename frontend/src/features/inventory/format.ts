/**
 * Quantity formatting for stock screens. Quantities cross the API boundary
 * as decimal strings (never floats); display trims trailing zeros to at
 * most 4 decimal places using the ledger string helpers.
 */
import {
  addDecimalStrings,
  compareDecimalStrings,
} from "@/features/ledger/format";

function groupInteger(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Trim a decimal string to <=4dp for display, e.g. "12.5000" -> "12.5". */
export function formatQuantity(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  const trimmed = value.trim();
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [integerRaw, fractionRaw = ""] = unsigned.split(".");
  const integer = (integerRaw ?? "0").replace(/^0+(?=\d)/, "") || "0";
  const fraction = fractionRaw.slice(0, 4).replace(/0+$/, "");
  const body = fraction ? `${groupInteger(integer)}.${fraction}` : groupInteger(integer);
  const isZero = integer === "0" && fraction === "";
  return `${negative && !isZero ? "-" : ""}${body}`;
}

/** Signed delta for the stock log: "+10", "-2.5", "0". */
export function formatSignedQuantity(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  const formatted = formatQuantity(value);
  if (formatted === "—" || formatted === "0") {
    return formatted;
  }
  return formatted.startsWith("-") ? formatted : `+${formatted}`;
}

function negateDecimal(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("-")) {
    return trimmed.slice(1) || "0";
  }
  return `-${trimmed}`;
}

/** a - b as a decimal string, via the ledger string adder (no floats). */
export function subtractDecimalStrings(a: string, b: string): string {
  return addDecimalStrings(a, negateDecimal(b));
}

export function isNegativeDecimal(value: string | null | undefined): boolean {
  if (!value) {
    return false;
  }
  return compareDecimalStrings(value.trim(), "0") < 0;
}

/** "2026-04-01T09:30:00Z" -> "2026-04-01 09:30". */
export function formatTimestamp(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  return value.replace("T", " ").slice(0, 16);
}
