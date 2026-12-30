import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { PanelBody } from "@/components/ui/panel";
import { t, tn } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { BudgetPeriod } from "./api";
import {
  cellsOutside,
  gridTotals,
  PAGE_SIZE,
  pasteRange,
  PERIOD_COUNT,
  periodMonth,
  readAmount,
  readRange,
  rowTotal,
  showAmount,
  tidyAmount,
  type DraftRow,
} from "./grid";

interface Cell {
  row: number;
  period: number;
}

interface Selection {
  from: Cell;
  to: Cell;
}

function edges({ from, to }: Selection) {
  return {
    top: Math.min(from.row, to.row),
    bottom: Math.max(from.row, to.row),
    left: Math.min(from.period, to.period),
    right: Math.max(from.period, to.period),
  };
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

export interface BudgetGridProps {
  periods: BudgetPeriod[];
  rows: DraftRow[];
  editable: boolean;
  busy: boolean;
  page: number;
  onPageChange: (page: number) => void;
  onChange: (rows: DraftRow[]) => void;
  onFill: (row: DraftRow) => void;
}

/**
 * Accounts down the page and 12 periods across. Enter and the up and down
 * arrows move within a column. Shift with an arrow or a click selects a range,
 * which can be copied, cleared, or pasted from a spreadsheet.
 */
export function BudgetGrid({
  periods,
  rows,
  editable,
  busy,
  page,
  onPageChange,
  onChange,
  onFill,
}: BudgetGridProps) {
  const table = useRef<HTMLTableElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [notPasted, setNotPasted] = useState(0);
  const first = (page - 1) * PAGE_SIZE;
  const shown = rows.slice(first, first + PAGE_SIZE);
  const totals = gridTotals(rows);
  const range = selection ? edges(selection) : null;
  const isRange = range !== null && (range.top !== range.bottom || range.left !== range.right);

  const focusCell = ({ row, period }: Cell): boolean => {
    const input = table.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${period}"]`);
    input?.focus();
    input?.select();
    return Boolean(input);
  };

  const setCell = (row: number, period: number, text: string) => {
    onChange(
      rows.map((item, index) =>
        index === row
          ? { ...item, amounts: item.amounts.map((old, at) => (at === period ? text : old)) }
          : item,
      ),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, cell: Cell) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const to = { ...cell, row: cell.row + (event.shiftKey ? -1 : 1) };
      if (focusCell(to)) setSelection({ from: to, to });
      return;
    }
    if (event.key === "Escape" && isRange) {
      setSelection({ from: cell, to: cell });
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && isRange && range) {
      event.preventDefault();
      const height = range.bottom - range.top + 1;
      const width = range.right - range.left + 1;
      const blank = Array.from({ length: height }, () => Array<string>(width).fill(""));
      onChange(pasteRange(rows, range.top, range.left, blank));
      return;
    }
    const arrow = ARROWS[event.key];
    if (!arrow) {
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      const current = selection ?? { from: cell, to: cell };
      const to = {
        row: Math.min(Math.max(current.to.row + arrow[0], first), first + shown.length - 1),
        period: Math.min(Math.max(current.to.period + arrow[1], 0), PERIOD_COUNT - 1),
      };
      setSelection({ from: current.from, to });
    } else if (arrow[0] !== 0) {
      // Left and right stay with the text, as in every other field.
      event.preventDefault();
      const to = { ...cell, row: cell.row + arrow[0] };
      if (focusCell(to)) setSelection({ from: to, to });
    }
  };

  const onCopy = (event: ClipboardEvent<HTMLInputElement>) => {
    if (!isRange || !range) {
      return;
    }
    event.preventDefault();
    const text = rows
      .slice(range.top, range.bottom + 1)
      .map((row) =>
        row.amounts
          .slice(range.left, range.right + 1)
          .map((amount) => readAmount(amount) ?? "")
          .join("\t"),
      )
      .join("\n");
    event.clipboardData.setData("text/plain", text);
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>, cell: Cell) => {
    const pasted = readRange(event.clipboardData.getData("text/plain"));
    if (pasted.length === 1 && pasted[0]?.length === 1 && !isRange) {
      return;
    }
    event.preventDefault();
    const start = range ? { row: range.top, period: range.left } : cell;
    onChange(pasteRange(rows, start.row, start.period, pasted));
    setNotPasted(cellsOutside(rows.length, start.row, start.period, pasted));
    const width = Math.max(...pasted.map((line) => line.length));
    setSelection({
      from: start,
      to: {
        row: Math.min(start.row + pasted.length, rows.length) - 1,
        period: Math.min(start.period + width, PERIOD_COUNT) - 1,
      },
    });
  };

  const totalRow = (label: string, amounts: string[], className?: string) => (
    <tr className={className}>
      <th scope="row" className="budget-account">
        {label}
      </th>
      {amounts.map((amount, index) => (
        <td key={index} className="num">
          {showAmount(amount)}
        </td>
      ))}
      {editable ? <td /> : null}
    </tr>
  );

  return (
    <>
      {notPasted > 0 ? (
        <PanelBody>
          <p className="field-error" role="alert">
            {tn(
              "budgets.cells-not-pasted",
              notPasted,
              {
                one: "{count} pasted cell did not fit in the grid and was left out. Add its account first, or start further left.",
                other:
                  "{count} pasted cells did not fit in the grid and were left out. Add their accounts first, or start further left.",
              },
            )}
          </p>
        </PanelBody>
      ) : null}
      <div className="table-scroll">
        <table ref={table} className="data-table doc-edit-table budget-grid">
          <caption className="sr-only">
            {t(
              "budgets.grid-caption",
              "Budget amounts, one row for each account and one column for each period.",
            )}
          </caption>
          <thead>
            <tr>
              <th scope="col" className="budget-account">
                {t("common.account", "Account")}
              </th>
              {periods.map((period) => (
                <th key={period.period_id} scope="col" className="num">
                  {periodMonth(period)}
                </th>
              ))}
              <th scope="col" className="num">
                {t("common.total", "Total")}
              </th>
              {editable ? <th scope="col">{t("common.action", "Action")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr className="empty-row">
                <td colSpan={PERIOD_COUNT + (editable ? 3 : 2)}>
                  <EmptyState title={t("budgets.no-amounts", "No amounts yet")}>
                    {editable
                      ? t("budgets.no-amounts-add", "Add an account to start the budget.")
                      : t("budgets.no-amounts-read-only", "Nothing was budgeted in this version.")}
                  </EmptyState>
                </td>
              </tr>
            ) : (
              shown.map((row, offset) => {
                const index = first + offset;
                const dimensions = row.dimensions
                  .map((entry) => `${entry.dimension_code}=${entry.value_code}`)
                  .join(", ");
                const label = [`${row.accountCode} · ${row.accountName}`, dimensions]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <tr key={row.key}>
                    <th scope="row" className="budget-account">
                      {row.accountCode} · {row.accountName}
                      <span className="cell-sub">
                        {[
                          row.accountType === "REVENUE"
                            ? t("budgets.income", "Income")
                            : t("budgets.cost", "Cost"),
                          dimensions,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </th>
                    {row.amounts.map((text, period) => {
                      const month = periods[period];
                      const inRange =
                        isRange &&
                        range !== null &&
                        index >= range.top &&
                        index <= range.bottom &&
                        period >= range.left &&
                        period <= range.right;
                      return (
                        <td key={period} className={cn("num", inRange && "is-in-range")}>
                          {editable ? (
                            <Input
                              data-cell={`${index}-${period}`}
                              aria-label={t("budgets.amount-for", "{account}, {month}", {
                                account: label,
                                month: month ? periodMonth(month) : period + 1,
                              })}
                              aria-invalid={readAmount(text) === undefined ? true : undefined}
                              autoComplete="off"
                              inputMode="decimal"
                              disabled={busy}
                              value={text}
                              onChange={(event) => setCell(index, period, event.target.value)}
                              onBlur={() => {
                                const tidy = tidyAmount(text);
                                if (tidy !== text) setCell(index, period, tidy);
                              }}
                              onMouseDown={(event) => {
                                const cell = { row: index, period };
                                if (event.shiftKey && selection) {
                                  event.preventDefault();
                                  setSelection({ from: selection.from, to: cell });
                                } else {
                                  setSelection({ from: cell, to: cell });
                                }
                              }}
                              onFocus={(event) => {
                                event.target.select();
                                const cell = { row: index, period };
                                setSelection({ from: cell, to: cell });
                              }}
                              onKeyDown={(event) => onKeyDown(event, { row: index, period })}
                              onCopy={onCopy}
                              onPaste={(event) => onPaste(event, { row: index, period })}
                            />
                          ) : text === "" ? (
                            "—"
                          ) : (
                            text
                          )}
                        </td>
                      );
                    })}
                    <td className="num">{showAmount(rowTotal(row))}</td>
                    {editable ? (
                      <td>
                        <span className="row-actions">
                          <Button
                            size="sm"
                            disabled={busy}
                            aria-label={t("budgets.fill-row", "Fill {account}", { account: label })}
                            onClick={() => onFill(row)}
                          >
                            {t("budgets.fill", "Fill")}
                          </Button>
                          <Button
                            size="sm"
                            disabled={busy}
                            aria-label={t("budgets.clear-row", "Clear {account}", { account: label })}
                            onClick={() =>
                              onChange(
                                rows.map((item) =>
                                  item.key === row.key
                                    ? { ...item, amounts: item.amounts.map(() => "") }
                                    : item,
                                ),
                              )
                            }
                          >
                            {t("budgets.clear", "Clear")}
                          </Button>
                        </span>
                      </td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
          {rows.length > 0 ? (
            <tfoot>
              {totalRow(t("budgets.total-income", "Total income"), totals.income)}
              {totalRow(t("budgets.total-costs", "Total costs"), totals.costs)}
              {totalRow(t("budgets.profit", "Profit"), totals.profit, "is-total")}
            </tfoot>
          ) : null}
        </table>
      </div>
      {rows.length > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={rows.length}
          unit={t("budgets.rows", "rows")}
          onPageChange={(next) => {
            setSelection(null);
            onPageChange(next);
          }}
        />
      ) : null}
    </>
  );
}
