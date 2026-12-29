/**
 * Quantity formatting for stock screens. Quantities cross the API boundary
 * as decimal strings (never floats); display trims trailing zeros to at
 * most 4 decimal places using the ledger string helpers.
 */
import {
  addDecimalStrings,
  compareDecimalStrings,
  normalizeDecimalText,
} from "@/features/ledger/format";
import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import type { LotRecord, LotStatus } from "./api";

function groupInteger(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Trim a decimal string to <=4dp for display, e.g. "12.5000" -> "12.5". */
export function formatQuantity(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  // Expand exponent Decimals from the API ("0E+4") before trimming zeros.
  const trimmed = normalizeDecimalText(value);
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

export const LOT_STATUSES: { value: LotStatus; label: string }[] = [
  { value: "SELLABLE", label: t("inventory.sellable", "Sellable") },
  { value: "QC_HOLD", label: t("inventory.qc-hold", "QC hold") },
  { value: "EXPIRED", label: t("inventory.expired", "Expired") },
  { value: "BLOCKED", label: t("inventory.blocked", "Blocked") },
];

const LOT_STATUS_TONES: Record<LotStatus, StatusPillTone> = {
  SELLABLE: "success",
  QC_HOLD: "warning",
  EXPIRED: "danger",
  BLOCKED: "muted",
};

export function lotStatusTone(status: LotStatus): StatusPillTone {
  return LOT_STATUS_TONES[status];
}

export function lotStatusLabel(status: LotStatus): string {
  return LOT_STATUSES.find((entry) => entry.value === status)?.label ?? status;
}

/** Lot number for a lot record, serial number for a serial record. */
export function lotDisplayNumber(
  lot: Pick<LotRecord, "lot_number" | "serial_number">,
): string {
  return lot.lot_number ?? lot.serial_number ?? "—";
}

/** Whole days from today until the ISO date (negative when past). */
export function daysUntil(isoDate: string, today = new Date()): number {
  const [year, month, day] = isoDate.slice(0, 10).split("-").map(Number);
  const target = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - now) / 86_400_000);
}

/** Expiry warning window used by the expiry panel and list filters. */
export const EXPIRY_WARNING_DAYS = 30;

export function isExpiredLot(lot: Pick<LotRecord, "expiry_date" | "status">): boolean {
  if (lot.status === "EXPIRED") {
    return true;
  }
  return lot.expiry_date !== null && daysUntil(lot.expiry_date) < 0;
}

export function isExpiringSoon(lot: Pick<LotRecord, "expiry_date" | "status">): boolean {
  if (lot.expiry_date === null || lot.status === "EXPIRED") {
    return false;
  }
  const days = daysUntil(lot.expiry_date);
  return days >= 0 && days <= EXPIRY_WARNING_DAYS;
}

/** "2026-04-01T09:30:00Z" -> "2026-04-01 09:30". */
export function formatTimestamp(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  return value.replace("T", " ").slice(0, 16);
}
