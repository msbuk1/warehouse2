import { z } from "zod";

import { trimDecimalZeros } from "@/features/charges/constants";
import {
  compareDecimalStrings,
  isValidUnsignedDecimal,
  normalizeDecimalText,
  normalizeMoney2dp,
} from "@/features/ledger/format";
import { t } from "@/lib/labels";

/**
 * Decimal-string validation and line maths for purchase orders (feature
 * 09). Quantities and costs allow at most 4 decimal places; every check
 * and calculation runs on the trimmed text with scaled BigInt integers
 * (the ledger helpers) — never through a binary float.
 */

export function isDecimalText(value: string): boolean {
  // Unsigned ledger decimal at 4dp: `.8` and `8.` are valid (normalized
  // first so compare points never carry leading-dot text).
  return isValidUnsignedDecimal(normalizeDecimalText(value), 4);
}

export function isValidQuantityText(value: string): boolean {
  return isDecimalText(value);
}

export function isPositiveQuantity(value: string): boolean {
  const text = normalizeDecimalText(value);
  return isDecimalText(text) && compareDecimalStrings(text, "0") > 0;
}

/**
 * True when a quantity text has a non-zero digit beyond the UoM precision
 * (EA = 0 decimal places, KG = 3). String math only, never a float: the
 * text is normalized first (`.5` -> `0.5`), then the fraction digits past
 * `precision` are inspected.
 *
 * Trailing zeros beyond the precision are NOT a violation, mirroring the
 * backend rule `quantity != quantity.quantize(quantum)` in
 * `validate_quantity_precision` (DEC-19/X-04): the check is by numeric
 * value, so `21.0`/`21.00` pass for EA while `0.5`/`.5` do not. A missing
 * or invalid precision (UoM lookup unavailable/loading) returns false so
 * the generic <=4dp validators above govern — never block on missing
 * lookup data. Unparseable text also returns false; the other validators
 * report it.
 */
export function hasTooManyDecimalPlaces(
  value: string,
  precision: number | null | undefined,
): boolean {
  if (
    precision === null ||
    precision === undefined ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 4
  ) {
    return false;
  }
  const normalized = normalizeDecimalText(value);
  if (!/^-?\d*\.\d*$/.test(normalized)) {
    return false;
  }
  const fraction = normalized.slice(normalized.indexOf(".") + 1);
  if (fraction.length <= precision) {
    return false;
  }
  return /[1-9]/.test(fraction.slice(precision));
}

/** Alias naming the quantity context of {@link hasTooManyDecimalPlaces}. */
export function quantityExceedsPrecision(
  value: string,
  precision: number | null | undefined,
): boolean {
  return hasTooManyDecimalPlaces(value, precision);
}

/** Unit cost: valid text and >= 0 (the unsigned pattern guarantees >= 0). */
export function isValidUnitCost(value: string): boolean {
  return isDecimalText(value);
}

/** Discount percent: valid text between 0 and 100 inclusive. */
export function isValidDiscountPercent(value: string): boolean {
  const text = normalizeDecimalText(value);
  return (
    isDecimalText(text) &&
    compareDecimalStrings(text, "100") <= 0
  );
}

export function isValidDateText(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

// ---------------------------------------------------------------------------
// Exact decimal multiplication on scaled BigInt integers (string math).
// ---------------------------------------------------------------------------

function parseScaled(value: string): { scaled: bigint; scale: number } | null {
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(normalizeDecimalText(value));
  if (!match) {
    return null;
  }
  const [, sign, integerRaw, fractionRaw = ""] = match;
  if (integerRaw === "" && fractionRaw === "") {
    return null;
  }
  const digits = `${integerRaw || "0"}${fractionRaw}`.replace(/^0+(?=\d)/, "");
  const scaled = BigInt(digits === "" ? "0" : digits);
  return { scaled: sign === "-" ? -scaled : scaled, scale: fractionRaw.length };
}

function fromScaled(scaled: bigint, scale: number): string {
  const negative = scaled < 0n;
  let digits = (negative ? -scaled : scaled).toString();
  if (scale === 0) {
    return `${negative ? "-" : ""}${digits}`;
  }
  digits = digits.padStart(scale + 1, "0");
  const integer = digits.slice(0, -scale) || "0";
  const fraction = digits.slice(-scale);
  return `${negative ? "-" : ""}${integer}.${fraction}`;
}

/** Exact product of two decimal strings (no rounding). */
export function multiplyDecimalStrings(a: string, b: string): string {
  const left = parseScaled(a);
  const right = parseScaled(b);
  if (!left || !right) {
    return "0";
  }
  return fromScaled(left.scaled * right.scaled, left.scale + right.scale);
}

/**
 * Discounted line net: qty × unit cost × (1 − discount/100), rounded
 * half-up to 2dp exactly like the server's round_line_money.
 */
export function lineNetAmount(
  quantity: string,
  unitCost: string,
  discountPercent: string,
): string {
  const qty = normalizeDecimalText(quantity);
  const cost = normalizeDecimalText(unitCost);
  const disc = normalizeDecimalText(discountPercent) || "0";
  if (!isDecimalText(qty) || !isDecimalText(cost) || !isDecimalText(disc)) {
    return "0";
  }
  const percentRemaining = subtractFrom100(disc);
  const exact = multiplyDecimalStrings(
    multiplyDecimalStrings(qty, cost),
    multiplyDecimalStrings(percentRemaining, "0.01"),
  );
  return normalizeMoney2dp(exact);
}

function subtractFrom100(value: string): string {
  const parsed = parseScaled(value);
  if (!parsed) {
    return "100";
  }
  const scale = Math.max(2, parsed.scale);
  const hundred = 100n * 10n ** BigInt(scale);
  const scaled = parsed.scaled * 10n ** BigInt(scale - parsed.scale);
  return fromScaled(hundred - scaled, scale);
}

/** VAT on a net amount at a percent rate, rounded half-up to 2dp. */
export function vatAmount(net: string, ratePct: string): string {
  const exact = multiplyDecimalStrings(
    multiplyDecimalStrings(net, ratePct),
    "0.01",
  );
  return normalizeMoney2dp(exact);
}

/** Received % (decimal string) as a 0dp half-up label plus a bar width. */
export function formatReceivedPercent(value: string): {
  label: string;
  width: number;
} {
  const parsed = parseScaled(value.trim());
  if (!parsed || parsed.scaled <= 0n) {
    return { label: "0%", width: 0 };
  }
  const divisor = 10n ** BigInt(parsed.scale);
  let rounded = parsed.scaled / divisor;
  const remainder = parsed.scaled % divisor;
  if (remainder * 2n >= divisor) {
    rounded += 1n;
  }
  const clamped = rounded > 100n ? 100n : rounded;
  return { label: `${clamped.toString()}%`, width: Number(clamped) };
}

// ---------------------------------------------------------------------------
// Document assessment (checks rail + row errors).
// ---------------------------------------------------------------------------

export interface PurchaseOrderAssessmentLine {
  productId: string;
  quantity: string;
  unitCost: string;
  discountPercent: string;
  expectedDate: string;
}

export interface PurchaseOrderAssessment {
  supplierOk: boolean;
  warehouseOk: boolean;
  linesOk: boolean;
  quantitiesOk: boolean;
  expectedOk: boolean;
  strictOk: boolean;
  pickedCount: number;
  lineQuantityError: boolean[];
  lineCostError: boolean[];
  lineDiscountError: boolean[];
  lineExpectedError: boolean[];
}

export function isPickedLine(line: PurchaseOrderAssessmentLine): boolean {
  return Boolean(line.productId);
}

export function assessPurchaseOrder(input: {
  supplierId: string;
  warehouseId: string;
  lines: PurchaseOrderAssessmentLine[];
}): PurchaseOrderAssessment {
  const pickedIndexes: number[] = [];
  const lineQuantityError: boolean[] = [];
  const lineCostError: boolean[] = [];
  const lineDiscountError: boolean[] = [];
  const lineExpectedError: boolean[] = [];

  input.lines.forEach((line, index) => {
    const picked = isPickedLine(line);
    if (picked) {
      pickedIndexes.push(index);
    }
    lineQuantityError[index] = picked && !isPositiveQuantity(line.quantity);
    lineCostError[index] = picked && !isValidUnitCost(line.unitCost);
    lineDiscountError[index] =
      picked &&
      line.discountPercent.trim() !== "" &&
      !isValidDiscountPercent(line.discountPercent);
    lineExpectedError[index] =
      picked && !isValidDateText(line.expectedDate);
  });

  const supplierOk = Boolean(input.supplierId);
  const warehouseOk = Boolean(input.warehouseId);
  const linesOk = pickedIndexes.length > 0;
  const quantitiesOk =
    linesOk &&
    pickedIndexes.every(
      (index) =>
        !lineQuantityError[index] &&
        !lineCostError[index] &&
        !lineDiscountError[index],
    );
  const expectedOk =
    linesOk && pickedIndexes.every((index) => !lineExpectedError[index]);

  return {
    supplierOk,
    warehouseOk,
    linesOk,
    quantitiesOk,
    expectedOk,
    strictOk: supplierOk && warehouseOk && linesOk && quantitiesOk && expectedOk,
    pickedCount: pickedIndexes.length,
    lineQuantityError,
    lineCostError,
    lineDiscountError,
    lineExpectedError,
  };
}

// ---------------------------------------------------------------------------
// Zod mirror of the backend rules (strict when the intended status is
// Entered or Confirmed; Planned tolerates an incomplete header/lines).
// ---------------------------------------------------------------------------

const lineSchema = z.object({
  productId: z.string(),
  quantity: z.string(),
  unitCost: z.string(),
  discountPercent: z.string(),
  expectedDate: z.string(),
});

export const purchaseOrderFormSchema = z
  .object({
    intendedStatus: z.union([z.literal(10), z.literal(20), z.literal(30)]),
    supplierId: z.string(),
    warehouseId: z.string(),
    orderDate: z.string(),
    lines: z.array(lineSchema),
  })
  .superRefine((values, ctx) => {
    const strict = values.intendedStatus >= 20;
    if (strict && !values.supplierId) {
      ctx.addIssue({
        code: "custom",
        path: ["supplierId"],
        message: t("purchasing.supplier-is-required", "Supplier is required."),
      });
    }
    if (strict && !values.warehouseId) {
      ctx.addIssue({
        code: "custom",
        path: ["warehouseId"],
        message: t("common.warehouse-is-required", "Warehouse is required."),
      });
    }
    const picked = values.lines.filter((line) => line.productId);
    if (strict && picked.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["lines"],
        message: t("purchasing.at-least-one-line-is-required", "At least one line is required."),
      });
    }
    picked.forEach((line, index) => {
      if (!isPositiveQuantity(line.quantity)) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "quantity"],
          message: t(
            "purchasing.line-index-quantity-must-be-greater-than",
            "Line {index}: quantity must be greater than zero.",
            { index: index + 1 },
          ),
        });
      }
      if (!isValidUnitCost(line.unitCost)) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "unitCost"],
          message: t(
            "purchasing.line-index-unit-cost-must-be-0",
            "Line {index}: unit cost must be 0 or more.",
            { index: index + 1 },
          ),
        });
      }
      if (
        line.discountPercent.trim() !== "" &&
        !isValidDiscountPercent(line.discountPercent)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "discountPercent"],
          message: t(
            "purchasing.line-index-discount-must-be-between-0",
            "Line {index}: discount must be between 0 and 100.",
            { index: index + 1 },
          ),
        });
      }
      if (strict && !isValidDateText(line.expectedDate)) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "expectedDate"],
          message: t(
            "purchasing.line-index-expected-date-is-required",
            "Line {index}: expected date is required.",
            { index: index + 1 },
          ),
        });
      }
    });
  });

export type PurchaseOrderFormValues = z.infer<typeof purchaseOrderFormSchema>;

/**
 * Warns when a quantity breaks what the supplier agreed. It never blocks the
 * order: the buyer may have a reason.
 */
export function quantityWarning(
  quantity: string,
  minimum: string | null | undefined,
  multiple: string | null | undefined,
): string | null {
  if (!isPositiveQuantity(quantity)) return null;
  const problems: string[] = [];
  if (minimum && compareDecimalStrings(normalizeDecimalText(quantity), minimum) < 0) {
    problems.push(t("purchasing.below-the-minimum", "below the minimum of {minimum}", { minimum: trimDecimalZeros(minimum) }));
  }
  const amount = parseScaled(quantity);
  const step = parseScaled(multiple ?? "0");
  if (multiple && amount && step && step.scaled > 0n) {
    const scale = Math.max(amount.scale, step.scale);
    const left = amount.scaled * 10n ** BigInt(scale - amount.scale);
    const right = step.scaled * 10n ** BigInt(scale - step.scale);
    if (left % right !== 0n) {
      problems.push(t("purchasing.not-a-multiple", "not a multiple of {multiple}", { multiple: trimDecimalZeros(multiple) }));
    }
  }
  if (problems.length === 0) return null;
  const text = problems.join(t("purchasing.problem-and", " and "));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
