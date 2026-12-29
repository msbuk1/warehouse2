import type { StatusPillTone } from "@/components/ui/status-pill";
import {
  addDecimalStrings,
  compareDecimalStrings,
  isPositiveDecimal,
  normalizeDecimalText,
} from "@/features/ledger/format";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/**
 * Supplier-payment vocabulary (feature 12). Statuses are word codes from
 * the backend (POSTED -> REVERSED); allocation sources are CASH (this
 * payment's money) and PARTY_CREDIT (a named held credit row, DEC-17).
 */

export const PAYMENT_PAGE_SIZE = 8;
export const RETURN_PAGE_SIZE = 8;
export const CREDIT_PAGE_SIZE = 8;

export const PAYMENT_VIEW_PERMISSION = "purchasing:payment:view";
export const PAYMENT_CREATE_PERMISSION = "purchasing:payment:create";
export const PAYMENT_REVERSE_PERMISSION = "purchasing:payment:reverse";
export const RETURN_VIEW_PERMISSION = "purchasing:return:view";
export const RETURN_CREATE_PERMISSION = "purchasing:return:create";
export const RETURN_REVERSE_PERMISSION = "purchasing:return:reverse";
export const PERFORMANCE_VIEW_PERMISSION = "purchasing:performance:view";

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  POSTED: t("common.posted", "Posted"),
  REVERSED: t("common.reversed", "Reversed"),
};

export const PAYMENT_STATUS_TONES: Record<string, StatusPillTone> = {
  POSTED: "default",
  REVERSED: "danger",
};

export function paymentStatusLabel(status: string): string {
  return PAYMENT_STATUS_LABELS[status] ?? sentenceCase(status);
}

export function paymentStatusTone(status: string): StatusPillTone {
  return PAYMENT_STATUS_TONES[status] ?? "default";
}

export const PAYMENT_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "POSTED", label: t("common.posted", "Posted") },
  { value: "REVERSED", label: t("common.reversed", "Reversed") },
];

export const RETURN_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "POSTED", label: t("common.posted", "Posted") },
  { value: "REVERSED", label: t("common.reversed", "Reversed") },
];

export const CREDIT_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "OPEN", label: t("common.open", "Open") },
  { value: "EXHAUSTED", label: t("purchasing.exhausted", "Exhausted") },
  { value: "REVERSED", label: t("common.reversed", "Reversed") },
];

export function creditStatusTone(status: string): StatusPillTone {
  if (status === "OPEN") return "default";
  if (status === "EXHAUSTED") return "success";
  return "danger";
}

/** A valid money amount to post or allocate: > 0, at most 2dp. */
export function isValidMoneyAmount(value: string): boolean {
  return isPositiveDecimal(value.trim());
}

/**
 * Open balance of a purchase invoice: grand total less live (ACTIVE)
 * allocations. The invoice payload carries no paid/open fields, so the
 * allocated total is summed from payment-detail allocations (both
 * sources) — see the entry/invoice-detail screens.
 */
export function openBalance(
  grandTotal: string,
  allocatedAmount: string,
): string {
  return addDecimalStrings(grandTotal, negate(allocatedAmount));
}

function negate(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("-")) return trimmed.slice(1) || "0";
  return trimmed === "0" ? "0" : `-${trimmed}`;
}

/** Sum of ACTIVE allocation amounts per purchase invoice id. */
export function allocatedByInvoice(
  payments: Array<{
    allocations: Array<{
      purchase_invoice_id: string | null;
      amount: string;
      status: string;
    }>;
  }>,
): Map<string, string> {
  const totals = new Map<string, string>();
  for (const payment of payments) {
    for (const allocation of payment.allocations) {
      if (allocation.status !== "ACTIVE" || !allocation.purchase_invoice_id) continue;
      const current = totals.get(allocation.purchase_invoice_id) ?? "0";
      totals.set(
        allocation.purchase_invoice_id,
        addDecimalStrings(current, allocation.amount),
      );
    }
  }
  return totals;
}

/**
 * Decimal fraction (0..1, string from the API) as a percent label.
 * Null rates render "—" — never a fake zero (P2P-24).
 */
export function formatRatePercent(rate: string | null | undefined): string {
  if (rate === null || rate === undefined || rate.trim() === "") return "—";
  // rate * 100 with string math, 1dp half-up, trailing .0 trimmed.
  // Normalise first: the API can send exponent Decimals ("0E+4" for a zero
  // rate), and BigInt("0E+4") throws, taking the whole screen down.
  const text = normalizeDecimalText(rate);
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [integerRaw = "0", fractionRaw = ""] = unsigned.split(".");
  const digits = `${integerRaw}${fractionRaw}`.replace(/^0+(?=\d)/, "");
  if (!/^\d*$/.test(digits)) return "—";
  // value = digits / 10^fraction.length; percent = value*100 with 1dp
  // => percent*10 = digits * 1000 / 10^fraction.length, rounded half-up.
  const numerator = (digits === "" ? 0n : BigInt(digits)) * 1000n;
  const divisor = 10n ** BigInt(fractionRaw.length);
  let scaled = numerator / divisor;
  const remainder = numerator % divisor;
  if (remainder * 2n >= divisor) scaled += 1n;
  const whole = scaled / 10n;
  const tenth = scaled % 10n;
  const body = tenth === 0n ? `${whole.toString()}%` : `${whole.toString()}.${tenth.toString()}%`;
  return `${negative && scaled !== 0n ? "-" : ""}${body}`;
}

export function compareMoney(a: string, b: string): number {
  return compareDecimalStrings(a, b);
}
