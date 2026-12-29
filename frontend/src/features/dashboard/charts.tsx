import { formatMoneyGBP, normalizeDecimalText } from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import { t } from "@/lib/labels";

/**
 * Hand-drawn SVG charts fed by the dashboard read model. Bar geometry is
 * scaled with BigInt integer math on the decimal strings (never floats);
 * only the final pixel counts become numbers.
 */

interface ScaledDecimal {
  scaled: bigint;
  scale: number;
}

function parseScaled(value: string): ScaledDecimal | null {
  const trimmed = normalizeDecimalText(value);
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match) return null;
  const [, sign, integerRaw, fractionRaw = ""] = match;
  if (integerRaw === "" && fractionRaw === "") return null;
  const digits = `${integerRaw || "0"}${fractionRaw}`.replace(/^0+(?=\d)/, "");
  const scaled = BigInt(digits === "" ? "0" : digits);
  return { scaled: sign === "-" ? -scaled : scaled, scale: fractionRaw.length };
}

function toCommonScale(values: readonly string[]): { scale: number; scaled: bigint[] } {
  const parsed = values.map((value) => parseScaled(value));
  let scale = 0;
  for (const entry of parsed) {
    if (entry && entry.scale > scale) scale = entry.scale;
  }
  const scaled = parsed.map((entry) => {
    if (!entry) return 0n;
    return entry.scaled * 10n ** BigInt(scale - entry.scale);
  });
  return { scale, scaled };
}

function fromScaled(scaled: bigint, scale: number): string {
  const negative = scaled < 0n;
  let digits = (negative ? -scaled : scaled).toString();
  if (scale === 0) return `${negative ? "-" : ""}${digits}`;
  digits = digits.padStart(scale + 1, "0");
  const integer = digits.slice(0, -scale) || "0";
  const fraction = digits.slice(-scale);
  return `${negative ? "-" : ""}${integer}.${fraction}`;
}

/** Pixel length for `value` against `max` (0 when value <= 0 or max <= 0). */
function scaledLength(value: string, max: string, maxPx: number): number {
  const { scaled } = toCommonScale([value, max]);
  const [valueScaled, maxScaled] = scaled;
  if (valueScaled === undefined || maxScaled === undefined || maxScaled <= 0n || valueScaled <= 0n) {
    return 0;
  }
  const px = (valueScaled * BigInt(maxPx)) / maxScaled;
  return px > BigInt(maxPx) ? maxPx : Number(px);
}

function maxDecimal(values: readonly string[]): string {
  let best = "0";
  let bestScaled: bigint | null = null;
  const { scaled } = toCommonScale(values);
  scaled.forEach((entry, index) => {
    if (bestScaled === null || entry > bestScaled) {
      bestScaled = entry;
      best = values[index] ?? "0";
    }
  });
  return best;
}

export interface StockCategoryBar {
  label: string;
  value: string;
}

export function StockValueChart({ categories }: { categories: StockCategoryBar[] }) {
  if (categories.length === 0) {
    return (
      <div className="empty-state">
        <strong>{t("dashboard.no-stock-value", "No stock value")}</strong>
        {t("dashboard.no-category-values-at-wac", "No category values at WAC.")}
      </div>
    );
  }
  const max = maxDecimal(categories.map((c) => c.value));
  const { scale, scaled: maxScaledList } = toCommonScale([max]);
  const maxScaled = maxScaledList[0] ?? 0n;
  const rows = categories.length;
  const axisY = 18 + rows * 34 + 6;
  const height = axisY + 22;
  const ticks = [0, 1, 2, 3, 4].map((index) => {
    const tickScaled = (maxScaled * BigInt(index)) / 4n;
    return {
      x: 100 + index * 82.5,
      label: index === 0 ? "0" : formatMoneyGBP(fromScaled(tickScaled, scale)),
    };
  });
  const desc = categories
    .map((c) => `${c.label} ${formatMoneyGBP(c.value)}`)
    .join(", ");

  return (
    <svg
      className="chart-svg"
      viewBox={`0 0 520 ${height}`}
      role="img"
      aria-labelledby="stock-chart-title stock-chart-desc"
    >
      <title id="stock-chart-title">{t(
        "dashboard.stock-value-by-category-at-weighted-average",
        "Stock value by category at weighted average cost",
      )}</title>
      <desc id="stock-chart-desc">{t("dashboard.horizontal-bar-chart-desc", "Horizontal bar chart: {desc}.", { desc })}</desc>
      {ticks.slice(1).map((tick) => (
        <line
          key={tick.x}
          className="chart-grid-line"
          x1={tick.x}
          y1="10"
          x2={tick.x}
          y2={axisY}
        />
      ))}
      {categories.map((category, index) => {
        const width = scaledLength(category.value, max, 330);
        return (
          <rect
            key={category.label}
            className={`chart-bar-${(index % 5) + 1}`}
            x="100"
            y={18 + index * 34}
            width={width}
            height="20"
          />
        );
      })}
      {categories.map((category, index) => (
        <text
          key={`label-${category.label}`}
          className="chart-label"
          x="92"
          y={31.5 + index * 34}
          textAnchor="end"
        >
          {category.label}
        </text>
      ))}
      {categories.map((category, index) => {
        const width = scaledLength(category.value, max, 330);
        return (
          <text
            key={`value-${category.label}`}
            className="chart-value"
            x={106 + width}
            y={31.5 + index * 34}
            textAnchor="start"
          >
            {formatMoneyGBP(category.value)}
          </text>
        );
      })}
      <line className="chart-axis-line" x1="100" y1={axisY} x2="430" y2={axisY} />
      {ticks.map((tick) => (
        <text
          key={`tick-${tick.x}`}
          className="chart-label"
          x={tick.x}
          y={axisY + 14}
          textAnchor="middle"
        >
          {tick.label}
        </text>
      ))}
    </svg>
  );
}

export interface ReceiptWeekBar {
  weekStart: string;
  quantity: string;
}

export function GoodsReceiptsChart({ weeks }: { weeks: ReceiptWeekBar[] }) {
  if (weeks.length === 0) {
    return (
      <div className="empty-state">
        <strong>{t("dashboard.no-receipts", "No receipts")}</strong>
        {t("dashboard.no-units-received-in-the-last-six", "No units received in the last six weeks.")}
      </div>
    );
  }
  const max = maxDecimal(weeks.map((w) => w.quantity));
  const { scale, scaled: maxScaledList } = toCommonScale([max]);
  const maxScaled = maxScaledList[0] ?? 0n;
  const baseline = 190;
  const slot = 440 / weeks.length;
  const barWidth = Math.min(44, Math.max(12, slot * 0.6));
  const gridLevels = [1, 0.75, 0.5, 0.25];
  const desc = weeks
    .map((w) => t(
      "dashboard.week-of-week-start-quantity",
      "Week of {weekStart} {quantity}",
      { weekStart: w.weekStart, quantity: formatQuantity(w.quantity) },
    ))
    .join(", ");

  return (
    <svg
      className="chart-svg"
      viewBox="0 0 520 220"
      role="img"
      aria-labelledby="receipts-chart-title receipts-chart-desc"
    >
      <title id="receipts-chart-title">{t("dashboard.goods-receipts-by-week", "Goods receipts by week")}</title>
      <desc id="receipts-chart-desc">{t(
        "dashboard.vertical-bar-chart-of-units-received-desc",
        "Vertical bar chart of units received: {desc}.",
        { desc },
      )}</desc>
      {gridLevels.map((level) => {
        const y = baseline - level * 176;
        const tickScaled = (maxScaled * BigInt(Math.round(level * 100))) / 100n;
        return (
          <g key={level}>
            <line className="chart-grid-line" x1="60" y1={y} x2="500" y2={y} />
            <text className="chart-label" x="52" y={y + 3} textAnchor="end">
              {formatQuantity(fromScaled(tickScaled, scale))}
            </text>
          </g>
        );
      })}
      {weeks.map((week, index) => {
        const h = scaledLength(week.quantity, max, 176);
        const x = 60 + index * slot + (slot - barWidth) / 2;
        return (
          <rect
            key={week.weekStart}
            className={index === weeks.length - 1 ? "chart-bar-accent" : "chart-bar-2"}
            x={x}
            y={baseline - h}
            width={barWidth}
            height={h}
          />
        );
      })}
      {weeks.map((week, index) => {
        const h = scaledLength(week.quantity, max, 176);
        const cx = 60 + index * slot + slot / 2;
        return (
          <text
            key={`value-${week.weekStart}`}
            className="chart-value"
            x={cx}
            y={baseline - h - 5}
            textAnchor="middle"
          >
            {formatQuantity(week.quantity)}
          </text>
        );
      })}
      <line className="chart-axis-line" x1="60" y1={baseline} x2="500" y2={baseline} />
      <text className="chart-label" x="52" y={baseline + 3} textAnchor="end">
        0
      </text>
      {weeks.map((week, index) => {
        const cx = 60 + index * slot + slot / 2;
        return (
          <text
            key={`label-${week.weekStart}`}
            className="chart-label"
            x={cx}
            y="206"
            textAnchor="middle"
          >
            {week.weekStart.slice(5)}
          </text>
        );
      })}
    </svg>
  );
}
