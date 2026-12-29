import type { StatusPillTone } from "@/components/ui/status-pill";
import {
  addDecimalStrings,
  compareDecimalStrings,
  normalizeDecimalText,
  normalizeMoney2dp,
} from "@/features/ledger/format";
import { multiplyDecimalStrings } from "@/features/purchasing/schemas";
import type {
  ForecastPeriodType,
  ForecastSource,
  PlannedPoStatus,
  SuggestionOut,
  SuggestionStatus,
} from "./api";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/**
 * Planning vocabulary (feature 18). Horizon copy is the P2I-16 banner shown
 * on every planning screen; accuracy values are fractions (0..1, possibly
 * negative) formatted as percents with string math only — never floats.
 */

export const FORECAST_PAGE_SIZE = 20;
export const SUGGESTION_PAGE_SIZE = 20;
export const PLANNED_PO_PAGE_SIZE = 20;

export const FORECAST_VIEW_PERMISSION = "planning:forecast:view";
export const FORECAST_EDIT_PERMISSION = "planning:forecast:edit";
export const FORECAST_IMPORT_PERMISSION = "planning:forecast:import";
export const POLICY_VIEW_PERMISSION = "planning:policy:view";
export const POLICY_EDIT_PERMISSION = "planning:policy:edit";
export const SUGGESTION_VIEW_PERMISSION = "planning:suggestion:view";
export const SUGGESTION_REVIEW_PERMISSION = "planning:suggestion:review";
/** Feature 19 planned purchase orders (purchasing scope; release doubles as approve). */
export const PLANNED_PO_VIEW_PERMISSION = "purchasing:planned_po:view";
export const PLANNED_PO_CREATE_PERMISSION = "purchasing:planned_po:create";
export const PLANNED_PO_EDIT_PERMISSION = "purchasing:planned_po:edit";
export const PLANNED_PO_CANCEL_PERMISSION = "purchasing:planned_po:cancel";
export const PLANNED_PO_RELEASE_PERMISSION = "purchasing:planned_po:release";

export const HORIZON_TEXT =
  t(
    "planning.horizon-past-actuals-immutable-present-snapshot-today",
    "Horizon · Past actuals immutable · Present snapshot {today} · Near-future firm = confirmed orders + POs · Far-future = forecast",
  );

export const FORECAST_PERIOD_TYPE_OPTIONS: Array<{
  value: ForecastPeriodType | "";
  label: string;
}> = [
  { value: "", label: t("common.all", "All") },
  { value: "MONTH", label: t("planning.month", "Month") },
  { value: "WEEK", label: t("planning.week", "Week") },
];

export const FORECAST_SOURCE_OPTIONS: Array<{
  value: ForecastSource;
  label: string;
}> = [
  { value: "MANUAL", label: t("planning.manual", "Manual") },
  { value: "STATISTICAL", label: t("planning.statistical", "Statistical") },
  { value: "PROMOTIONAL", label: t("planning.promotional", "Promotional") },
];

const SOURCE_TONES: Record<ForecastSource, StatusPillTone> = {
  MANUAL: "muted",
  STATISTICAL: "default",
  PROMOTIONAL: "warning",
};

export function forecastSourceTone(source: string): StatusPillTone {
  return SOURCE_TONES[source as ForecastSource] ?? "default";
}

export const SUGGESTION_STATUS_FILTER_OPTIONS: Array<{
  value: SuggestionStatus | "";
  label: string;
}> = [
  { value: "", label: t("common.all", "All") },
  { value: "OPEN", label: t("common.open", "Open") },
  { value: "SUPPRESSED", label: t("planning.suppressed", "Suppressed") },
  { value: "REVIEWED", label: t("planning.reviewed", "Reviewed") },
  { value: "CONVERTED", label: t("planning.converted", "Converted") },
];

const STATUS_TONES: Record<SuggestionStatus, StatusPillTone> = {
  OPEN: "warning",
  SUPPRESSED: "muted",
  REVIEWED: "success",
  CONVERTED: "default",
};

export function suggestionStatusTone(status: string): StatusPillTone {
  return STATUS_TONES[status as SuggestionStatus] ?? "default";
}

export function suppressionReasonLabel(reason: string | null): string {
  return reason ? sentenceCase(reason) : "";
}

/**
 * Backend mirror (feature 19 convert): only OPEN/REVIEWED suggestions with
 * a supplier and a positive recommended quantity convert; anything else is
 * rejected for the whole batch. The suggestions checkbox mirrors that here.
 */
export function isConvertibleSuggestion(row: SuggestionOut): boolean {
  return (
    (row.status === "OPEN" || row.status === "REVIEWED") &&
    Boolean(row.supplier_id) &&
    !row.no_supplier &&
    row.recommended_qty !== null &&
    compareDecimalStrings(row.recommended_qty, "0") > 0
  );
}

export function convertHint(row: SuggestionOut): string | undefined {
  if (isConvertibleSuggestion(row)) {
    return undefined;
  }
  if (row.status === "SUPPRESSED") {
    return t(
      "planning.suppressed-suggestions-cannot-be-converted",
      "Suppressed suggestions cannot be converted",
    );
  }
  if (row.status === "CONVERTED") {
    return t("planning.already-converted-to-a-planned-po", "Already converted to a planned PO");
  }
  if (!row.supplier_id || row.no_supplier) {
    return t("planning.no-supplier-cannot-be-converted", "No supplier — cannot be converted");
  }
  if (row.recommended_qty === null) {
    return t(
      "planning.no-recommended-quantity-cannot-be-converted",
      "No recommended quantity — cannot be converted",
    );
  }
  return t(
    "planning.recommended-quantity-is-zero-cannot-be-converted",
    "Recommended quantity is zero — cannot be converted",
  );
}

export const PLANNED_PO_STATUS_FILTER_OPTIONS: Array<{
  value: PlannedPoStatus | "";
  label: string;
}> = [
  { value: "", label: t("common.all", "All") },
  { value: "DRAFT", label: t("planning.draft", "Draft") },
  { value: "APPROVED", label: t("common.approved", "Approved") },
  { value: "ORDERED", label: t("common.ordered", "Ordered") },
  { value: "CANCELLED", label: t("common.cancelled", "Cancelled") },
];

const PLANNED_PO_STATUS_TONES: Record<PlannedPoStatus, StatusPillTone> = {
  DRAFT: "muted",
  APPROVED: "success",
  ORDERED: "default",
  CANCELLED: "danger",
};

export function plannedPoStatusTone(status: string): StatusPillTone {
  return PLANNED_PO_STATUS_TONES[status as PlannedPoStatus] ?? "default";
}

/** qty × estimated unit cost as a 2dp money string; null when no estimate. */
export function estimatedLineTotal(
  quantity: string,
  estimatedUnitCost: string | null,
): string | null {
  if (estimatedUnitCost === null || estimatedUnitCost.trim() === "") {
    return null;
  }
  return normalizeMoney2dp(multiplyDecimalStrings(quantity, estimatedUnitCost));
}

/**
 * Σ qty × estimate over lines with an estimate, as a 2dp string; null when
 * no line carries an estimate (the payload has no server total).
 */
export function plannedPoEstimatedTotal(
  lines: ReadonlyArray<{ quantity: string; estimated_unit_cost: string | null }>,
): string | null {
  let any = false;
  let total = "0";
  for (const line of lines) {
    const amount = estimatedLineTotal(line.quantity, line.estimated_unit_cost);
    if (amount !== null) {
      any = true;
      total = addDecimalStrings(total, amount);
    }
  }
  return any ? normalizeMoney2dp(total) : null;
}

/**
 * Client-side mirror of the server period-start rules: MONTH periods start
 * on day 1, WEEK periods start on a Monday. Returns an inline error or null.
 */
export function periodStartError(
  periodType: ForecastPeriodType,
  value: string,
): string | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return t("planning.period-start-must-be-a-date-yyyy", "Period start must be a date (YYYY-MM-DD)");
  }
  const [yearText = "0", monthText = "1", dayText = "1"] = trimmed.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (periodType === "MONTH") {
    return day === 1 ? null : t("planning.month-periods-start-on-day-01", "Month periods start on day 01");
  }
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday === 1 ? null : t("planning.week-periods-start-on-a-monday", "Week periods start on a Monday");
}

/**
 * Client-side mirror of the server period-stop rules: the stop is a date,
 * aligned like a period start (MONTH day 1, WEEK Monday), and never before
 * the start date. Returns an inline error or null.
 */
export function periodStopError(
  periodType: ForecastPeriodType,
  value: string,
  startDate: string,
): string | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return t("planning.period-stop-must-be-a-date-yyyy", "Period stop must be a date (YYYY-MM-DD)");
  }
  const [yearText = "0", monthText = "1", dayText = "1"] = trimmed.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (periodType === "MONTH") {
    if (day !== 1) {
      return t("planning.month-stop-must-be-the-first-day", "Month stop must be the first day of the month");
    }
  } else {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (weekday !== 1) {
      return t("planning.week-stop-must-be-a-monday", "Week stop must be a Monday");
    }
  }
  const start = startDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(start) && trimmed < start) {
    return t("planning.stop-date-must-not-be-before-start", "Stop date must not be before start date");
  }
  return null;
}

/** Parse a decimal string to scaled hundredths of a percent (BigInt). */
function accuracyPercentTenths(value: string): bigint | null {
  const trimmed = normalizeDecimalText(value);
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const [, sign, integerRaw, fractionRaw = ""] = match;
  if (integerRaw === "" && fractionRaw === "") {
    return null;
  }
  const digits = `${integerRaw}${fractionRaw}`.replace(/^0+(?=\d)/, "");
  const magnitude = digits === "" ? 0n : BigInt(digits);
  if (magnitude === 0n) {
    return 0n;
  }
  // percent with 1dp = fraction * 1000, rounded half-up.
  const numerator = magnitude * 1000n;
  const divisor = 10n ** BigInt(fractionRaw.length);
  let scaled = numerator / divisor;
  const remainder = numerator % divisor;
  if (remainder * 2n >= divisor) {
    scaled += 1n;
  }
  return sign === "-" ? -scaled : scaled;
}

function formatPercentTenths(tenths: bigint): string {
  const negative = tenths < 0n;
  const magnitude = negative ? -tenths : tenths;
  const whole = magnitude / 10n;
  const tenth = magnitude % 10n;
  const body =
    tenth === 0n
      ? `${whole.toString()}%`
      : `${whole.toString()}.${tenth.toString()}%`;
  return `${negative && magnitude !== 0n ? "-" : ""}${body}`;
}

/** Accuracy fraction ("0.875") as a percent label ("87.5%"); null -> "—". */
export function formatAccuracyPercent(
  accuracy: string | null | undefined,
): string {
  if (accuracy === null || accuracy === undefined || accuracy.trim() === "") {
    return "—";
  }
  const tenths = accuracyPercentTenths(accuracy);
  return tenths === null ? "—" : formatPercentTenths(tenths);
}

/**
 * Mean accuracy over the non-null rows, as a percent label. Tenths are
 * summed with BigInt and divided by the scored count — never floats.
 */
export function averageAccuracyPercent(
  accuracies: Array<string | null>,
): string {
  let total = 0n;
  let count = 0;
  for (const accuracy of accuracies) {
    if (accuracy === null || accuracy.trim() === "") {
      continue;
    }
    const tenths = accuracyPercentTenths(accuracy);
    if (tenths === null) {
      continue;
    }
    total += tenths;
    count += 1;
  }
  if (count === 0) {
    return "—";
  }
  const divisor = BigInt(count);
  const negative = total < 0n;
  const magnitude = negative ? -total : total;
  let mean = magnitude / divisor;
  const remainder = magnitude % divisor;
  if (remainder * 2n >= divisor) {
    mean += 1n;
  }
  return formatPercentTenths(negative ? -mean : mean);
}

export function scoredAccuracyCount(accuracies: Array<string | null>): number {
  return accuracies.filter(
    (accuracy) => accuracy !== null && accuracy.trim() !== "",
  ).length;
}
