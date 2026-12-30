import { formatMoneyGBP, normalizeDecimal, sumDecimalStrings } from "@/features/ledger/format";
import { currentLanguage } from "@/lib/labels";
import type { BudgetPeriod, BudgetRowDimension, BudgetRowOut, BudgetUpdateInput } from "./api";

export const PERIOD_COUNT = 12;

/** Rows drawn at once; totals always cover the whole budget. */
export const PAGE_SIZE = 25;

export function pageOfRow(row: number): number {
  return Math.floor(row / PAGE_SIZE) + 1;
}

/** One account and dimension combination while it is being edited. */
export interface DraftRow {
  key: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  dimensions: BudgetRowDimension[];
  /** What is in each period's box: "" is not budgeted, "0.00" is a budget of nothing. */
  amounts: string[];
}

export function rowKey(
  accountId: string,
  dimensions: readonly Pick<BudgetRowDimension, "dimension_id" | "value_id">[],
): string {
  const pairs = dimensions.map((entry) => `${entry.dimension_id}=${entry.value_id}`).sort();
  return [accountId, ...pairs].join("|");
}

/** "1234.5" is shown as "1,234.50". */
export function showAmount(amount: string): string {
  return formatMoneyGBP(amount).replace("£", "");
}

/**
 * The API amount for typed or pasted text: null for blank, undefined when it
 * is not an amount. Accepts £, thousands commas and (100.00) for a negative,
 * which is how spreadsheets copy figures.
 */
export function readAmount(text: string): string | null | undefined {
  const plain = text.replace(/[£,\s]/g, "");
  if (plain === "" || plain === "-") {
    return null;
  }
  const match = /^(-|\()?(\d{0,14})(?:\.(\d{0,2}))?(\))?$/.exec(plain);
  if (!match || (!match[2] && !match[3]) || (match[1] === "(") !== (match[4] === ")")) {
    return undefined;
  }
  const amount = normalizeDecimal(`${match[2] || "0"}.${match[3] ?? ""}`);
  return match[1] && !/^[0.]*$/.test(amount) ? `-${amount}` : amount;
}

/** Tidies text when the user leaves a box; text that is not an amount stays. */
export function tidyAmount(text: string): string {
  const amount = readAmount(text);
  return amount === undefined ? text : amount === null ? "" : showAmount(amount);
}

export function draftRow(row: BudgetRowOut): DraftRow {
  return {
    key: rowKey(row.account_id, row.dimensions),
    accountId: row.account_id,
    accountCode: row.account_code,
    accountName: row.account_name,
    accountType: row.account_type,
    dimensions: row.dimensions,
    amounts: row.amounts.map((amount) => (amount === null ? "" : showAmount(amount))),
  };
}

export function isBlank(row: DraftRow): boolean {
  return row.amounts.every((text) => text.trim() === "");
}

export function sortRows(rows: readonly DraftRow[]): DraftRow[] {
  const order = (row: DraftRow) =>
    [
      row.accountCode,
      ...row.dimensions.map((entry) => `${entry.dimension_code} ${entry.value_code}`),
    ].join(" ");
  return [...rows].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/** The saved rows, plus rows added on screen that have no amounts yet. */
export function rowsAfterSave(saved: readonly BudgetRowOut[], rows: readonly DraftRow[]): DraftRow[] {
  const next = saved.map(draftRow);
  const keys = new Set(next.map((row) => row.key));
  return sortRows([...next, ...rows.filter((row) => isBlank(row) && !keys.has(row.key))]);
}

/** The rows that differ from the saved budget, as the API wants them. */
export function changedRows(
  saved: readonly BudgetRowOut[],
  rows: readonly DraftRow[],
): NonNullable<BudgetUpdateInput["rows"]> {
  const before = new Map(saved.map((row) => [rowKey(row.account_id, row.dimensions), row.amounts]));
  return rows.flatMap((row) => {
    const amounts = row.amounts.map((text) => readAmount(text));
    const old = before.get(row.key);
    if (amounts.every((amount, index) => amount === (old?.[index] ?? null))) {
      return [];
    }
    return [
      {
        account_id: row.accountId,
        dimensions: row.dimensions.map(({ dimension_id, value_id }) => ({ dimension_id, value_id })),
        amounts: amounts.map((amount) => amount ?? null),
      },
    ];
  });
}

export function firstInvalidCell(rows: readonly DraftRow[]): { row: number; period: number } | null {
  for (const [row, { amounts }] of rows.entries()) {
    const period = amounts.findIndex((text) => readAmount(text) === undefined);
    if (period >= 0) {
      return { row, period };
    }
  }
  return null;
}

export function rowTotal(row: DraftRow): string {
  return sumDecimalStrings(row.amounts.map((text) => readAmount(text) ?? ""));
}

export interface GridTotals {
  income: string[];
  costs: string[];
  profit: string[];
}

/** Income, costs and profit for each period, then for the year. */
export function gridTotals(rows: readonly DraftRow[]): GridTotals {
  const sum = (income: boolean) => {
    const periods = Array.from({ length: PERIOD_COUNT }, (_, period) =>
      sumDecimalStrings(
        rows
          .filter((row) => (row.accountType === "REVENUE") === income)
          .map((row) => readAmount(row.amounts[period] ?? "") ?? ""),
      ),
    );
    return [...periods, sumDecimalStrings(periods)];
  };
  const income = sum(true);
  const costs = sum(false);
  const minus = (amount: string) => (amount.startsWith("-") ? amount.slice(1) : `-${amount}`);
  return {
    income,
    costs,
    profit: income.map((amount, index) => sumDecimalStrings([amount, minus(costs[index] ?? "0")])),
  };
}

/** A copied spreadsheet range: rows on lines, cells split by tabs. */
export function readRange(text: string): string[][] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => line.split("\t"));
}

/** Filled cells of a pasted range that fall outside the budget. */
export function cellsOutside(
  rowCount: number,
  startRow: number,
  startPeriod: number,
  range: readonly string[][],
): number {
  return range
    .flatMap((cells, down) =>
      cells.filter(
        (text, across) =>
          text.trim() !== "" &&
          (startRow + down >= rowCount || startPeriod + across >= PERIOD_COUNT),
      ),
    ).length;
}

/** Writes a range with its top left corner at the given cell; the rest is dropped. */
export function pasteRange(
  rows: readonly DraftRow[],
  startRow: number,
  startPeriod: number,
  range: readonly string[][],
): DraftRow[] {
  return rows.map((row, index) => {
    const cells = range[index - startRow];
    if (!cells) {
      return row;
    }
    return {
      ...row,
      amounts: row.amounts.map((text, period) => {
        const pasted = cells[period - startPeriod];
        return pasted === undefined ? text : tidyAmount(pasted.trim());
      }),
    };
  });
}

/** "Apr 26" for the month a period starts in. */
export function periodMonth(period: Pick<BudgetPeriod, "start_date">): string {
  return new Intl.DateTimeFormat(currentLanguage() === "en" ? "en-GB" : currentLanguage(), {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  }).format(new Date(`${period.start_date}T00:00:00Z`));
}
