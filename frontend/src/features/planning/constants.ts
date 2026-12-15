import type { StatusPillTone } from "@/components/ui/status-pill";
import type {
  ForecastPeriodType,
  ForecastSource,
  SuggestionStatus,
} from "./api";

/**
 * Planning vocabulary (feature 18). Horizon copy is the P2I-16 banner shown
 * on every planning screen; accuracy values are fractions (0..1, possibly
 * negative) formatted as percents with string math only — never floats.
 */

export const FORECAST_PAGE_SIZE = 20;
export const SUGGESTION_PAGE_SIZE = 20;

export const FORECAST_VIEW_PERMISSION = "planning:forecast:view";
export const FORECAST_EDIT_PERMISSION = "planning:forecast:edit";
export const FORECAST_IMPORT_PERMISSION = "planning:forecast:import";
export const POLICY_VIEW_PERMISSION = "planning:policy:view";
export const POLICY_EDIT_PERMISSION = "planning:policy:edit";
export const SUGGESTION_VIEW_PERMISSION = "planning:suggestion:view";
export const SUGGESTION_REVIEW_PERMISSION = "planning:suggestion:review";

export const HORIZON_TEXT =
  "HORIZON · PAST ACTUALS IMMUTABLE · PRESENT SNAPSHOT {today} · NEAR-FUTURE FIRM = CONFIRMED ORDERS + POs · FAR-FUTURE = FORECAST";

export const FORECAST_PERIOD_TYPE_OPTIONS: Array<{
  value: ForecastPeriodType | "";
  label: string;
}> = [
  { value: "", label: "ALL" },
  { value: "MONTH", label: "MONTH" },
  { value: "WEEK", label: "WEEK" },
];

export const FORECAST_SOURCE_OPTIONS: Array<{
  value: ForecastSource;
  label: string;
}> = [
  { value: "MANUAL", label: "MANUAL" },
  { value: "STATISTICAL", label: "STATISTICAL" },
  { value: "PROMOTIONAL", label: "PROMOTIONAL" },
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
  { value: "", label: "ALL" },
  { value: "OPEN", label: "OPEN" },
  { value: "SUPPRESSED", label: "SUPPRESSED" },
  { value: "REVIEWED", label: "REVIEWED" },
  { value: "CONVERTED", label: "CONVERTED" },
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
  return reason ? reason.replaceAll("_", " ") : "";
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
    return "PERIOD START MUST BE A DATE (YYYY-MM-DD)";
  }
  const [yearText = "0", monthText = "1", dayText = "1"] = trimmed.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (periodType === "MONTH") {
    return day === 1 ? null : "MONTH PERIODS START ON DAY 01";
  }
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday === 1 ? null : "WEEK PERIODS START ON A MONDAY";
}

/** Parse a decimal string to scaled hundredths of a percent (BigInt). */
function accuracyPercentTenths(value: string): bigint | null {
  const trimmed = value.trim();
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
