import { normalizeDecimalText } from "@/features/ledger/format";

/**
 * Display helpers for reporting screens. Money and quantities stay decimal
 * strings end to end (ledger/inventory format helpers); the only numeric
 * work added here is rate display (fraction -> percent), done with plain
 * text shifts on the decimal string so no float ever appears.
 */

/** Drop empty/undefined entries so export params match the screen query. */
export function cleanExportParams(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Supplier-performance rates arrive as fractions in [0, 1] (backend
 * received/ordered). Render as a trimmed percent: "0.8571" -> "85.71%",
 * "1" -> "100%", null -> "—". String shift only, never a float.
 */
export function formatRatePercent(
  value: string | null | undefined,
): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  // Expand exponent Decimals from the API ("0E+4" is a zero rate) before
  // shifting digits, or the label renders the raw exponent text.
  const trimmed = normalizeDecimalText(value);
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [integerRaw = "0", fractionRaw = ""] = unsigned.split(".");
  const integer = integerRaw.replace(/^0+(?=\d)/, "") || "0";
  const shiftedInteger = `${integer}${fractionRaw.slice(0, 2).padEnd(2, "0")}`.replace(
    /^0+(?=\d)/,
    "",
  );
  const shiftedFraction = fractionRaw.slice(2).replace(/0+$/, "");
  const body = shiftedFraction
    ? `${shiftedInteger}.${shiftedFraction}`
    : shiftedInteger;
  return `${negative && body !== "0" ? "-" : ""}${body}%`;
}
