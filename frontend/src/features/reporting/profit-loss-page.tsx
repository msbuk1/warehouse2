import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import { DimensionControls } from "./dimension-controls";
import { cleanExportParams } from "./format";
import { GlTreeTable, TotalsStrip } from "./gl-tree-table";
import {
  AccountDrill,
  DateField,
  ParamActions,
  ReportError,
  ReportLoading,
  ToggleField,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { profitLossQueryOptions } from "./queries";

export interface ProfitLossSearch {
  fromDate: string;
  toDate: string;
  showComparatives: boolean;
  showZeros: boolean;
  dimensionId: string;
  dimensionMode: string;
  dimensionValueId: string;
  page: number;
}

const PAGE_SIZE = 20;
const DATE_RANGE_ERROR = "FROM DATE MUST BE ON OR BEFORE TO DATE.";

export function ProfitLossPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<ProfitLossSearch>) {
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const [dateError, setDateError] = useState<string | null>(null);
  const [comparativesInput, setComparativesInput] = useState(
    search.showComparatives,
  );
  const [showZerosInput, setShowZerosInput] = useState(search.showZeros);
  const [dimensionIdInput, setDimensionIdInput] = useState(search.dimensionId);
  const [dimensionModeInput, setDimensionModeInput] = useState(
    search.dimensionMode,
  );
  const [dimensionValueIdInput, setDimensionValueIdInput] = useState(
    search.dimensionValueId,
  );

  const query = useQuery(
    profitLossQueryOptions({
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
      showComparatives: search.showComparatives,
      showZeros: search.showZeros,
      dimensionId: search.dimensionId || undefined,
      dimensionMode: (search.dimensionMode || undefined) as
        | "group"
        | "filter"
        | undefined,
      dimensionValueId: search.dimensionValueId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;
  const meta = data?.meta;
  const showComparatives = meta?.show_comparatives ?? search.showComparatives;

  const apply = () => {
    if (fromInput && toInput && fromInput > toInput) {
      setDateError(DATE_RANGE_ERROR);
      return;
    }
    setDateError(null);
    onSearchChange({
      fromDate: fromInput,
      toDate: toInput,
      showComparatives: comparativesInput,
      showZeros: showZerosInput,
      dimensionId: dimensionIdInput,
      dimensionMode: dimensionModeInput,
      dimensionValueId: dimensionModeInput === "filter" ? dimensionValueIdInput : "",
      page: 1,
    });
  };

  const reset = () => {
    setDateError(null);
    setFromInput("");
    setToInput("");
    setComparativesInput(false);
    setShowZerosInput(false);
    setDimensionIdInput("");
    setDimensionModeInput("");
    setDimensionValueIdInput("");
    onSearchChange({
      fromDate: "",
      toDate: "",
      showComparatives: false,
      showZeros: false,
      dimensionId: "",
      dimensionMode: "",
      dimensionValueId: "",
      page: 1,
    });
  };

  const dimensionSummary = meta?.dimension_code
    ? ` · DIMENSION ${meta.dimension_code} (${meta.dimension_mode ?? ""})`
    : "";
  const printSummary = meta
    ? `${formatDate(meta.from_date)} TO ${formatDate(meta.to_date)}${
        meta.show_comparatives && meta.comparative_from_date
          ? ` · COMPARATIVE ${formatDate(meta.comparative_from_date)} TO ${formatDate(meta.comparative_to_date)}`
          : ""
      }${dimensionSummary}`
    : "LOADING (DEFAULTS TO THE CURRENT FISCAL PERIOD)";

  return (
    <ReportShell
      title="PROFIT AND LOSS"
      subtitle={
        meta
          ? `${formatDate(meta.from_date)} TO ${formatDate(meta.to_date)} · EXCLUDES CLOSING ENTRIES`
          : "DEFAULTS TO THE CURRENT FISCAL PERIOD"
      }
      printSummary={printSummary}
      exportRequest={
        canExport
          ? {
              reportKey: "profit_loss",
              params: cleanExportParams({
                from_date: meta?.from_date ?? search.fromDate,
                to_date: meta?.to_date ?? search.toDate,
                show_comparatives: search.showComparatives,
                show_zeros: search.showZeros,
                dimension_id: search.dimensionId,
                dimension_mode: search.dimensionMode,
                dimension_value_id:
                  search.dimensionMode === "filter"
                    ? search.dimensionValueId
                    : undefined,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Profit and loss parameters">
          <form
            className="filter-bar"
            aria-label="Profit and loss parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="pl-from"
              label="FROM"
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "pl-date-error" : undefined}
            />
            <DateField
              id="pl-to"
              label="TO"
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "pl-date-error" : undefined}
            />
            <ToggleField
              id="pl-comparatives"
              label="SHOW COMPARATIVES"
              checked={comparativesInput}
              onChange={setComparativesInput}
            />
            <ToggleField
              id="pl-show-zeros"
              label="SHOW ZERO LINES"
              checked={showZerosInput}
              onChange={setShowZerosInput}
            />
            <DimensionControls
              idPrefix="pl"
              dimensionId={dimensionIdInput}
              mode={dimensionModeInput}
              valueId={dimensionValueIdInput}
              onDimensionChange={setDimensionIdInput}
              onModeChange={setDimensionModeInput}
              onValueChange={setDimensionValueIdInput}
            />
            <ParamActions onReset={reset} />
          </form>
          {dateError ? (
            <PanelBody>
              <div
                className="error-state"
                id="pl-date-error"
                role="alert"
                data-testid="pl-date-error"
              >
                [!] {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="profit-loss-title">
        <PanelHead
          title="PROFIT AND LOSS"
          id="profit-loss-title"
          meta={data ? `${data.pagination.total} ROWS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING POSTED JOURNALS FOR THE PERIOD." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE PROFIT AND LOSS STATEMENT COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: "INCOME TOTAL",
                    value: formatMoneyGBP(data.totals.income_total),
                    testId: "pl-income-total",
                  },
                  {
                    label: "EXPENSES TOTAL",
                    value: formatMoneyGBP(data.totals.expenses_total),
                    testId: "pl-expenses-total",
                  },
                  {
                    label: "PROFIT FOR PERIOD",
                    value: formatMoneyGBP(data.totals.profit_for_period),
                    testId: "pl-profit-total",
                  },
                  ...(showComparatives
                    ? [
                        {
                          label: "COMPARATIVE PROFIT",
                          value: formatMoneyGBP(
                            data.totals.comparative_profit_for_period ?? "0",
                          ),
                          testId: "pl-comparative-profit-total",
                        },
                      ]
                    : []),
                ]}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption="Profit and loss grouped by account type with income, expenses and profit for the period."
              columns={[
                {
                  key: "amount",
                  header: (
                    <>
                      AMOUNT
                      {meta ? (
                        <span className="cell-sub">
                          {formatDate(meta.from_date)} TO {formatDate(meta.to_date)}
                        </span>
                      ) : null}
                    </>
                  ),
                  value: (row) => row.amount,
                },
                ...(showComparatives
                  ? [
                      {
                        key: "comparative",
                        header: (
                          <>
                            COMPARATIVE
                            {meta?.comparative_from_date ? (
                              <span className="cell-sub">
                                {formatDate(meta.comparative_from_date)} TO{" "}
                                {formatDate(meta.comparative_to_date)}
                              </span>
                            ) : null}
                          </>
                        ),
                        value: (row: (typeof data.data)[number]) =>
                          row.comparative_amount,
                      },
                    ]
                  : []),
              ]}
              renderAccount={(row) => (
                <AccountDrill
                  accountId={row.account_id}
                  accountCode={row.account_code}
                  accountName={row.account_name}
                  filled={{ from: meta?.from_date, to: meta?.to_date }}
                />
              )}
              emptyTitle="NO DATA FOR PERIOD"
              emptyMessage="NO POSTED REVENUE OR EXPENSE JOURNALS IN THIS PERIOD."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="ROWS"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
