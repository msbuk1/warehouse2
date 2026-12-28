/**
 * Decimal-string helpers for ledger amounts. Money crosses the API boundary
 * as decimal strings; these helpers add, compare and format them using only
 * string manipulation and BigInt scaled integers — never binary floats.
 */

interface DecimalParts {
  negative: boolean;
  integer: string;
  fraction: string;
}

const DECIMAL_TEXT = /^(-?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/**
 * Split a decimal string into sign/integer/fraction. Exponent notation is
 * expanded by shifting the decimal point in the text (never via a float):
 * the API serialises Python Decimals, and a zero rate such as
 * Decimal(0) / Decimal("0.0001") arrives as "0E+4", which BigInt() rejects
 * outright ("Cannot convert 0E+4 to a BigInt") and plain parsers silently
 * read as zero. Exponents beyond +/-50 are refused so a hostile or corrupt
 * value cannot expand into an unbounded string.
 */
function splitDecimal(value: string): DecimalParts | null {
  const match = DECIMAL_TEXT.exec(value.trim());
  if (!match) {
    return null;
  }
  const [, sign, integerRaw, fractionRaw, exponentRaw] = match;
  const fraction = fractionRaw ?? "";
  if (integerRaw === "" && fraction === "") {
    return null;
  }
  const exponent = exponentRaw === undefined ? 0 : Number(exponentRaw);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 50) {
    return null;
  }
  const digits = integerRaw + fraction;
  const point = integerRaw.length + exponent;
  let integer: string;
  let expandedFraction: string;
  if (point <= 0) {
    integer = "0";
    expandedFraction = `${"0".repeat(-point)}${digits}`;
  } else if (point >= digits.length) {
    integer = `${digits}${"0".repeat(point - digits.length)}`;
    expandedFraction = "";
  } else {
    integer = digits.slice(0, point);
    expandedFraction = digits.slice(point);
  }
  return {
    negative: sign === "-",
    integer: integer === "" ? "0" : integer,
    fraction: expandedFraction,
  };
}

function toScaledBigInt(value: string, scale: number): bigint | null {
  const parts = splitDecimal(value);
  if (!parts || parts.fraction.length > scale) {
    return null;
  }
  const digits = (parts.integer + parts.fraction.padEnd(scale, "0")).replace(
    /^0+(?=\d)/,
    "",
  );
  const scaled = BigInt(digits === "" ? "0" : digits);
  return parts.negative ? -scaled : scaled;
}

function fromScaledBigInt(value: bigint, scale: number): string {
  const negative = value < 0n;
  let digits = (negative ? -value : value).toString();
  if (scale === 0) {
    return `${negative ? "-" : ""}${digits}`;
  }
  digits = digits.padStart(scale + 1, "0");
  const integer = digits.slice(0, -scale) || "0";
  const fraction = digits.slice(-scale);
  return `${negative ? "-" : ""}${integer}.${fraction}`;
}

function scaleOf(values: readonly string[]): number {
  let scale = 0;
  for (const value of values) {
    const parts = splitDecimal(value);
    if (parts && parts.fraction.length > scale) {
      scale = parts.fraction.length;
    }
  }
  return scale;
}

export function decimalPlaces(value: string): number {
  const parts = splitDecimal(value);
  return parts ? parts.fraction.length : 0;
}

/**
 * True when the text is a plain unsigned decimal with at most N places.
 * Leading-dot (`.8`) and trailing-dot (`8.`) forms are accepted because
 * splitDecimal already parses them; `.`, `` and `..8` are not.
 */
export function isValidUnsignedDecimal(
  value: string,
  maxDecimals = 2,
): boolean {
  const parts = splitDecimal(value);
  return (
    parts !== null &&
    !parts.negative &&
    parts.fraction.length <= maxDecimals
  );
}

/**
 * Canonical text for a hand-typed decimal: trims whitespace, `.8` -> `0.8`
 * and `8.` -> `8` (sign and fraction digits, including trailing zeros,
 * preserved). Text splitDecimal cannot parse (``, `.`, `..8`) is returned
 * trimmed so validators still report it. String math only, never a float.
 */
export function normalizeDecimalText(value: string): string {
  const trimmed = value.trim();
  const parts = splitDecimal(trimmed);
  if (!parts) {
    return trimmed;
  }
  const integer = parts.integer.replace(/^0+(?=\d)/, "");
  const sign = parts.negative ? "-" : "";
  return parts.fraction === ""
    ? `${sign}${integer}`
    : `${sign}${integer}.${parts.fraction}`;
}

/** Pads (or truncates, without rounding) to exactly `places` decimals. */
export function normalizeDecimal(value: string, places = 2): string {
  const parts = splitDecimal(value);
  if (!parts) {
    return places === 0 ? "0" : `0.${"0".repeat(places)}`;
  }
  const fraction = parts.fraction.slice(0, places).padEnd(places, "0");
  const sign = parts.negative ? "-" : "";
  return places === 0
    ? `${sign}${parts.integer.replace(/^0+(?=\d)/, "")}`
    : `${sign}${parts.integer.replace(/^0+(?=\d)/, "")}.${fraction}`;
}

/**
 * Round a decimal string to exactly 2dp, ROUND_HALF_UP (half away from
 * zero), using scaled BigInt integers — never floats. For form boundaries
 * where the server stores NUMERIC(18,4) but the UI cap is 2dp, e.g.
 * "5000.0000" -> "5000.00" and "10.0050" -> "10.01". Invalid or empty input
 * is returned trimmed so schema validation can report it.
 */
export function normalizeMoney2dp(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") {
    return trimmed;
  }
  const parts = splitDecimal(trimmed);
  if (!parts) {
    return trimmed;
  }
  const scale = parts.fraction.length;
  if (scale <= 2) {
    const scaled = toScaledBigInt(trimmed, 2);
    return scaled === null ? trimmed : fromScaledBigInt(scaled, 2);
  }
  const scaled = toScaledBigInt(trimmed, scale);
  if (scaled === null) {
    return trimmed;
  }
  const divisor = 10n ** BigInt(scale - 2);
  const negative = scaled < 0n;
  const magnitude = negative ? -scaled : scaled;
  let quotient = magnitude / divisor;
  const remainder = magnitude % divisor;
  if (remainder * 2n >= divisor) {
    quotient += 1n;
  }
  return fromScaledBigInt(negative ? -quotient : quotient, 2);
}

export function addDecimalStrings(a: string, b: string): string {
  const scale = scaleOf([a, b]);
  const left = toScaledBigInt(a, scale) ?? 0n;
  const right = toScaledBigInt(b, scale) ?? 0n;
  return fromScaledBigInt(left + right, scale);
}

export function sumDecimalStrings(values: readonly string[]): string {
  let total = "0";
  for (const value of values) {
    if (value.trim() !== "") {
      total = addDecimalStrings(total, value);
    }
  }
  return total;
}

export function compareDecimalStrings(a: string, b: string): number {
  const scale = scaleOf([a, b]);
  const left = toScaledBigInt(a, scale) ?? 0n;
  const right = toScaledBigInt(b, scale) ?? 0n;
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

export function decimalEquals(a: string, b: string): boolean {
  return compareDecimalStrings(a, b) === 0;
}

export function isZeroDecimal(value: string): boolean {
  const text = value.trim();
  if (text === "") {
    return true;
  }
  return decimalEquals(text, "0");
}

export function isPositiveDecimal(value: string): boolean {
  const text = value.trim();
  return isValidUnsignedDecimal(text) && compareDecimalStrings(text, "0") > 0;
}

export function absDifferenceDecimal(a: string, b: string): string {
  const scale = Math.max(2, scaleOf([a, b]));
  const left = toScaledBigInt(a, scale) ?? 0n;
  const right = toScaledBigInt(b, scale) ?? 0n;
  const difference = left >= right ? left - right : right - left;
  return fromScaledBigInt(difference, scale);
}

/** Formats a decimal string as GBP without converting through a float. */
export function formatMoneyGBP(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  const normalized = normalizeDecimal(value, 2);
  const negative = normalized.startsWith("-");
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [integerRaw, fractionRaw] = unsigned.split(".");
  const integer = (integerRaw ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}£${integer}.${fractionRaw ?? "00"}`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  return value.slice(0, 10);
}

export interface FiscalYearSpan {
  start_date: string;
  end_date: string;
}

function yearOf(value: string): number | null {
  const match = /^(\d{4})/.exec(value);
  return match ? Number(match[1]) : null;
}

/**
 * Financial-year label derived from its start and end dates: "2026/27" when
 * the year crosses into a second calendar year, or just the start year
 * ("2026") when it sits inside a single calendar year. Returns "" when the
 * dates do not carry a four-digit year.
 */
export function fiscalYearLabel(span: FiscalYearSpan): string {
  const startYear = yearOf(span.start_date);
  const endYear = yearOf(span.end_date);
  if (startYear === null || endYear === null) {
    return "";
  }
  if (startYear === endYear) {
    return String(startYear);
  }
  return `${startYear}/${String(endYear).slice(-2)}`;
}

/**
 * Format a financial period as year label plus two-digit period number:
 * "2026/27-01" for period 1 of 2026/27, or "2026-01" for a fiscal year inside
 * one calendar year. Falls back to the padded period number when the span
 * has no readable year.
 */
export function formatPeriod(span: FiscalYearSpan, periodNumber: number): string {
  const padded = String(periodNumber).padStart(2, "0");
  const year = fiscalYearLabel(span);
  return year ? `${year}-${padded}` : padded;
}

export function todayISODate(): string {
  return new Date().toISOString().slice(0, 10);
}
