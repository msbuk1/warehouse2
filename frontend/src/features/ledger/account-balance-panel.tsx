import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import type { AccountMovementOut } from "./api";
import { dimensionSourceLabel } from "./constants";
import { apiErrorMessage } from "./errors";
import { formatDate, formatMoneyGBP, todayISODate } from "./format";
import {
  accountBalanceQueryOptions,
  accountMovementsQueryOptions,
} from "./queries";

export interface AccountBalancePanelProps {
  accountId: string;
  /** Code of the viewed account; descendant lines on a header rollup differ. */
  accountCode: string;
  /** Report drill prefill: movement range start (YYYY-MM-DD). */
  initialFrom?: string;
  /** Report drill prefill: movement range end (YYYY-MM-DD). */
  initialTo?: string;
  /** Report drill prefill: balance as-at date; defaults to today. */
  asAt?: string;
}

const PAGE_SIZE = 20;

/** Blank for a zero side, mirroring the journal lines table. */
function movementAmount(value: string): string {
  const formatted = formatMoneyGBP(value);
  return formatted === "£0.00" ? "" : formatted;
}

function humanisedSourceType(sourceType: string): string {
  return sourceType.replaceAll("_", " ");
}

/**
 * The journal's source document. Only source types with one obvious detail
 * route link through (the id's `:index` suffix on grouped postings is
 * dropped); everything else is plain humanised text. The raw source id is
 * never rendered, so no GUID reaches the screen.
 */
function MovementSource({ row }: { row: AccountMovementOut }): ReactNode {
  if (!row.source_type) {
    return "—";
  }
  const label = humanisedSourceType(row.source_type);
  const sourceId = row.source_id?.split(":")[0];
  if (!sourceId) {
    return label;
  }
  switch (row.source_type) {
    case "PURCHASE_INVOICE":
      return (
        <Link
          className="row-link"
          to="/purchasing/purchase-invoices/$purchaseInvoiceId"
          params={{ purchaseInvoiceId: sourceId }}
        >
          {label}
        </Link>
      );
    case "SALES_INVOICE":
      return (
        <Link
          className="row-link"
          to="/sales/sales-invoices/$salesInvoiceId"
          params={{ salesInvoiceId: sourceId }}
        >
          {label}
        </Link>
      );
    case "GOODS_RECEIPT":
      return (
        <Link
          className="row-link"
          to="/purchasing/goods-receipts/$goodsReceiptId"
          params={{ goodsReceiptId: sourceId }}
        >
          {label}
        </Link>
      );
    case "SHIPMENT":
      return (
        <Link
          className="row-link"
          to="/sales/shipments/$shipmentId"
          params={{ shipmentId: sourceId }}
        >
          {label}
        </Link>
      );
    case "PURCHASE_RETURN":
      return (
        <Link
          className="row-link"
          to="/purchasing/purchase-returns/$purchaseReturnId"
          params={{ purchaseReturnId: sourceId }}
        >
          {label}
        </Link>
      );
    case "SALES_RETURN":
      return (
        <Link
          className="row-link"
          to="/sales/sales-returns/$salesReturnId"
          params={{ salesReturnId: sourceId }}
        >
          {label}
        </Link>
      );
    case "STOCK_DOCUMENT":
      return (
        <Link
          className="row-link"
          to="/inventory/documents/$documentId"
          params={{ documentId: sourceId }}
        >
          {label}
        </Link>
      );
    default:
      return label;
  }
}

/**
 * Balance and movement history for one account (header accounts roll up all
 * descendants server-side). Figures are decimal strings on the normal side;
 * a negative balance is an opposite-side balance and is shown as such.
 */
export function AccountBalancePanel({
  accountId,
  accountCode,
  initialFrom,
  initialTo,
  asAt: initialAsAt,
}: AccountBalancePanelProps) {
  const [asAt, setAsAt] = useState(() => initialAsAt ?? todayISODate());
  const [fromInput, setFromInput] = useState(() => initialFrom ?? "");
  const [toInput, setToInput] = useState(() => initialTo ?? "");
  const [applied, setApplied] = useState({
    fromDate: initialFrom ?? "",
    toDate: initialTo ?? "",
  });
  const [page, setPage] = useState(1);

  const balanceQuery = useQuery(accountBalanceQueryOptions(accountId, asAt));
  const movementsQuery = useQuery(
    accountMovementsQueryOptions(accountId, {
      page,
      pageSize: PAGE_SIZE,
      fromDate: applied.fromDate || undefined,
      toDate: applied.toDate || undefined,
    }),
  );
  const balance = balanceQuery.data;
  const movements = movementsQuery.data;
  const viewedCode = movements?.account_code ?? balance?.account_code ?? accountCode;

  return (
    <Panel className="account-balance-panel" aria-labelledby="account-balance-title">
      <PanelHead
        title="BALANCE & MOVEMENTS"
        id="account-balance-title"
        meta={
          balance
            ? `${balance.account_code} · BALANCE (${balance.normal_side})`
            : "LEDGER"
        }
      />
      <PanelBody>
        <form
          className="filter-bar"
          aria-label="Account balance as at date"
          onSubmit={(event) => event.preventDefault()}
        >
          <div className="filter-field">
            <label htmlFor="account-balance-as-at">BALANCE AS AT</label>
            <Input
              id="account-balance-as-at"
              type="date"
              value={asAt}
              onChange={(event) => setAsAt(event.target.value)}
            />
          </div>
          <span className="cell-sub">
            BALANCE IS ON THE NORMAL SIDE. NEGATIVE MEANS AN OPPOSITE-SIDE
            BALANCE.
          </span>
        </form>
        {balanceQuery.isPending ? (
          <div className="empty-state">
            <strong>LOADING BALANCE</strong>
            READING THE ACCOUNT BALANCE.
          </div>
        ) : balanceQuery.isError ? (
          <>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                balanceQuery.error,
                "THE ACCOUNT BALANCE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void balanceQuery.refetch()}>
                [ RETRY ]
              </Button>
            </div>
          </>
        ) : balance ? (
          <div className="kpi-strip" data-testid="account-balance-strip">
            <div className="kpi is-primary">
              <span className="kpi-index">01</span>
              <span className="kpi-label">
                BALANCE ({balance.normal_side})
              </span>
              <div className="kpi-value" data-testid="account-balance-amount">
                {formatMoneyGBP(balance.balance)}
              </div>
              <div className="kpi-meta">
                AS AT {formatDate(balance.as_at)}
              </div>
            </div>
            <div className="kpi">
              <span className="kpi-index">02</span>
              <span className="kpi-label">TOTAL DEBIT</span>
              <div className="kpi-value" data-testid="account-total-debit">
                {formatMoneyGBP(balance.total_debit)}
              </div>
              <div className="kpi-meta">TO {formatDate(balance.as_at)}</div>
            </div>
            <div className="kpi">
              <span className="kpi-index">03</span>
              <span className="kpi-label">TOTAL CREDIT</span>
              <div className="kpi-value" data-testid="account-total-credit">
                {formatMoneyGBP(balance.total_credit)}
              </div>
              <div className="kpi-meta">TO {formatDate(balance.as_at)}</div>
            </div>
            <div className="kpi">
              <span className="kpi-index">04</span>
              <span className="kpi-label">ACCOUNT</span>
              <div className="kpi-value">{balance.account_code}</div>
              <div className="kpi-meta">
                {balance.account_name} · {balance.account_type}
                {balance.is_header ? " · HEADER ROLLUP" : ""}
              </div>
            </div>
          </div>
        ) : null}
      </PanelBody>

      <form
        className="filter-bar"
        aria-label="Account movement filters"
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setApplied({ fromDate: fromInput, toDate: toInput });
        }}
      >
        <div className="filter-field">
          <label htmlFor="account-movements-from-date">FROM DATE</label>
          <Input
            id="account-movements-from-date"
            type="date"
            value={fromInput}
            onChange={(event) => setFromInput(event.target.value)}
          />
        </div>
        <div className="filter-field">
          <label htmlFor="account-movements-to-date">TO DATE</label>
          <Input
            id="account-movements-to-date"
            type="date"
            value={toInput}
            onChange={(event) => setToInput(event.target.value)}
          />
        </div>
        <div className="filter-actions">
          <Button type="submit">[ APPLY ]</Button>
          <Button
            type="button"
            onClick={() => {
              setFromInput("");
              setToInput("");
              setApplied({ fromDate: "", toDate: "" });
              setPage(1);
            }}
          >
            [ RESET ]
          </Button>
        </div>
      </form>

      {movementsQuery.isPending ? (
        <div className="empty-state">
          <strong>LOADING MOVEMENTS</strong>
          READING THE ACCOUNT HISTORY.
        </div>
      ) : movementsQuery.isError ? (
        <PanelBody>
          <div className="error-state" role="alert">
            [!]{" "}
            {apiErrorMessage(
              movementsQuery.error,
              "THE ACCOUNT MOVEMENTS COULD NOT BE LOADED.",
            )}
          </div>
          <div className="form-actions">
            <Button onClick={() => void movementsQuery.refetch()}>
              [ RETRY ]
            </Button>
          </div>
        </PanelBody>
      ) : movements ? (
        <>
          <PanelBody>
            <div className="doc-meta-grid" data-testid="account-movements-strip">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">OPENING BALANCE</span>
                <span
                  className="doc-meta-value"
                  data-testid="account-opening-balance"
                >
                  {formatMoneyGBP(movements.opening_balance)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">TOTAL DEBIT IN RANGE</span>
                <span
                  className="doc-meta-value"
                  data-testid="account-range-total-debit"
                >
                  {formatMoneyGBP(movements.total_debit)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">TOTAL CREDIT IN RANGE</span>
                <span
                  className="doc-meta-value"
                  data-testid="account-range-total-credit"
                >
                  {formatMoneyGBP(movements.total_credit)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">CLOSING BALANCE</span>
                <span
                  className="doc-meta-value"
                  data-testid="account-closing-balance"
                >
                  {formatMoneyGBP(movements.closing_balance)}
                </span>
              </div>
            </div>
          </PanelBody>
          <div className="table-scroll">
            <table className="data-table doc-table account-movements-table">
              <caption className="sr-only">
                Account movements with accounting date, journal, description,
                source, debit, credit, running balance and dimensions.
              </caption>
              <thead>
                <tr>
                  <th scope="col">DATE</th>
                  <th scope="col">JOURNAL</th>
                  <th scope="col">DESCRIPTION</th>
                  <th scope="col">SOURCE</th>
                  <th scope="col" className="num">
                    DEBIT
                  </th>
                  <th scope="col" className="num">
                    CREDIT
                  </th>
                  <th scope="col" className="num">
                    RUNNING BALANCE
                  </th>
                  <th scope="col">DIMENSIONS</th>
                </tr>
              </thead>
              <tbody>
                {applied.fromDate ? (
                  <tr data-testid="account-opening-row">
                    <td colSpan={6} className="desc">
                      <strong>OPENING BALANCE</strong>
                    </td>
                    <td className="num">
                      {formatMoneyGBP(movements.opening_balance)}
                    </td>
                    <td>—</td>
                  </tr>
                ) : null}
                {movements.data.length === 0 ? (
                  <tr className="empty-row">
                    <td colSpan={8}>
                      <EmptyState title="NO MOVEMENTS IN THIS RANGE">
                        NO MOVEMENTS IN THIS RANGE FOR THE CURRENT FILTERS.
                      </EmptyState>
                    </td>
                  </tr>
                ) : (
                  movements.data.map((row) => (
                    <tr key={row.journal_line_id}>
                      <td>{formatDate(row.accounting_date)}</td>
                      <td>
                        <Link
                          className="row-link"
                          to="/finance/journals/$journalId"
                          params={{ journalId: row.journal_id }}
                        >
                          {row.journal_number ?? "—"}
                        </Link>
                      </td>
                      <td className="desc">
                        {row.description ?? row.journal_description ?? "—"}
                        {row.account_code !== viewedCode ? (
                          <>
                            {" "}
                            <span className="cell-sub">
                              <span className="sku">{row.account_code}</span> ·{" "}
                              {row.account_name}
                            </span>
                          </>
                        ) : null}
                        <span className="row-flags">
                          {row.journal_status === "REVERSED" ? (
                            <StatusPill tone="muted">REVERSED</StatusPill>
                          ) : null}
                          {row.reverses_id ? (
                            <StatusPill tone="default">REVERSAL</StatusPill>
                          ) : null}
                          {row.is_closing ? (
                            <StatusPill tone="warning">CLOSING</StatusPill>
                          ) : null}
                        </span>
                      </td>
                      <td>
                        <MovementSource row={row} />
                      </td>
                      <td className="num">{movementAmount(row.debit)}</td>
                      <td className="num">{movementAmount(row.credit)}</td>
                      <td className="num">
                        {formatMoneyGBP(row.running_balance)}
                      </td>
                      <td>
                        {(row.dimensions ?? []).length > 0 ? (
                          <span className="dimension-list">
                            {(row.dimensions ?? []).map((entry) => (
                              <span
                                key={entry.dimension_id}
                                className="cell-sub"
                                data-testid={`account-movement-dimension-${entry.dimension_code}`}
                              >
                                {entry.dimension_code}={entry.value_code} ·{" "}
                                {dimensionSourceLabel(entry.source)}{" "}
                              </span>
                            ))}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {movements ? (
        <PanelFoot>
          <Pagination
            page={movements.pagination.page}
            pageSize={movements.pagination.page_size}
            total={movements.pagination.total}
            onPageChange={setPage}
            unit="MOVEMENTS"
          />
        </PanelFoot>
      ) : null}
    </Panel>
  );
}
