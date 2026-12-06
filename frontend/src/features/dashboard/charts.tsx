export interface StockCategory {
  label: string;
  value: number;
  width: number;
}

const STOCK_CATEGORIES: StockCategory[] = [
  { label: "DRIVES", value: 85250, width: 330 },
  { label: "HYDRAULICS", value: 41120, width: 159.2 },
  { label: "ELECTRICAL", value: 25291, width: 97.9 },
  { label: "RAW MATERIAL", value: 14615, width: 56.6 },
  { label: "OTHER", value: 18782.8, width: 72.7 },
];

const format = (value: number) =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
  }).format(value);

export function StockValueChart() {
  return (
    <svg
      className="chart-svg"
      viewBox="0 0 520 220"
      role="img"
      aria-labelledby="stock-chart-title stock-chart-desc"
    >
      <title id="stock-chart-title">Stock value by category at weighted average cost</title>
      <desc id="stock-chart-desc">
        Horizontal bar chart: Drives £85,250.00, Hydraulics £41,120.00, Electrical £25,291.00, Raw
        Material £14,615.00, Other £18,782.80.
      </desc>
      <line className="chart-grid-line" x1="177.42" y1="10" x2="177.42" y2="192" />
      <line className="chart-grid-line" x1="254.84" y1="10" x2="254.84" y2="192" />
      <line className="chart-grid-line" x1="332.26" y1="10" x2="332.26" y2="192" />
      <line className="chart-grid-line" x1="409.68" y1="10" x2="409.68" y2="192" />
      {STOCK_CATEGORIES.map((category, index) => (
        <rect
          key={category.label}
          className={`chart-bar-${index + 1}`}
          x="100"
          y={18 + index * 34}
          width={category.width}
          height="20"
        />
      ))}
      {STOCK_CATEGORIES.map((category, index) => (
        <text
          key={category.label}
          className="chart-label"
          x="92"
          y={31.5 + index * 34}
          textAnchor="end"
        >
          {category.label}
        </text>
      ))}
      {STOCK_CATEGORIES.map((category, index) => (
        <text
          key={category.label}
          className="chart-value"
          x={106 + category.width}
          y={31.5 + index * 34}
          textAnchor="start"
        >
          {format(category.value)}
        </text>
      ))}
      <line className="chart-axis-line" x1="100" y1="192" x2="430" y2="192" />
      <text className="chart-label" x="100" y="206" textAnchor="middle">0</text>
      <text className="chart-label" x="177.42" y="206" textAnchor="middle">20K</text>
      <text className="chart-label" x="254.84" y="206" textAnchor="middle">40K</text>
      <text className="chart-label" x="332.26" y="206" textAnchor="middle">60K</text>
      <text className="chart-label" x="409.68" y="206" textAnchor="middle">80K</text>
    </svg>
  );
}

const RECEIPT_WEEKS = [
  { label: "W41", value: 420, height: 92.4, y: 97.6 },
  { label: "W42", value: 510, height: 112.2, y: 77.8 },
  { label: "W43", value: 380, height: 83.6, y: 106.4 },
  { label: "W44", value: 620, height: 136.4, y: 53.6 },
  { label: "W45", value: 580, height: 127.6, y: 62.4 },
  { label: "W46", value: 710, height: 156.2, y: 33.8 },
];

export function GoodsReceiptsChart() {
  return (
    <svg
      className="chart-svg"
      viewBox="0 0 520 220"
      role="img"
      aria-labelledby="receipts-chart-title receipts-chart-desc"
    >
      <title id="receipts-chart-title">Goods receipts by week</title>
      <desc id="receipts-chart-desc">
        Vertical bar chart of units received over six weeks: W41 420, W42 510, W43 380, W44 620, W45
        580, W46 710. Week 46 is the current week.
      </desc>
      <line className="chart-grid-line" x1="60" y1="14" x2="500" y2="14" />
      <line className="chart-grid-line" x1="60" y1="58" x2="500" y2="58" />
      <line className="chart-grid-line" x1="60" y1="102" x2="500" y2="102" />
      <line className="chart-grid-line" x1="60" y1="146" x2="500" y2="146" />
      {RECEIPT_WEEKS.map((week, index) => (
        <rect
          key={week.label}
          className={index === RECEIPT_WEEKS.length - 1 ? "chart-bar-accent" : "chart-bar-2"}
          x={74.67 + index * 73.33}
          y={week.y}
          width="44"
          height={week.height}
        />
      ))}
      {RECEIPT_WEEKS.map((week, index) => (
        <text
          key={week.label}
          className="chart-value"
          x={96.67 + index * 73.33}
          y={week.y - 5}
          textAnchor="middle"
        >
          {week.value}
        </text>
      ))}
      <line className="chart-axis-line" x1="60" y1="190" x2="500" y2="190" />
      <text className="chart-label" x="52" y="17" textAnchor="end">800</text>
      <text className="chart-label" x="52" y="61" textAnchor="end">600</text>
      <text className="chart-label" x="52" y="105" textAnchor="end">400</text>
      <text className="chart-label" x="52" y="149" textAnchor="end">200</text>
      <text className="chart-label" x="52" y="193" textAnchor="end">0</text>
      {RECEIPT_WEEKS.map((week, index) => (
        <text
          key={week.label}
          className="chart-label"
          x={96.67 + index * 73.33}
          y="206"
          textAnchor="middle"
        >
          {week.label}
        </text>
      ))}
    </svg>
  );
}
