import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import { t } from "@/lib/labels";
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
const DATE_RANGE_ERROR = t("reporting.from-date-must-be-on-or-before", "From date must be on or before to date.");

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
    ? ` · ${t(
      "reporting.dimension-dimension-code-dimension-mode",
      "Dimension {dimensionCode}, {dimensionMode}",
      { dimensionCode: meta.dimension_code, dimensionMode: meta.dimension_mode ?? "" },
    )}`
    : "";
  const printSummary = meta
    ? t("reporting.from-date-to-to-date-comparative-from-date-dimension-summary", "{fromDate} to {toDate}{comparativeFromDate}{dimensionSummary}", { fromDate: formatDate(meta.from_date), toDate: formatDate(meta.to_date), comparativeFromDate: meta.show_comparatives && meta.comparative_from_date
          ? ` · ${t(
            "reporting.comparative-comparative-from-date-to-comparative-to-date",
            "Comparative {comparativeFromDate} to {comparativeToDate}",
            { comparativeFromDate: formatDate(meta.comparative_from_date), comparativeToDate: formatDate(meta.comparative_to_date) },
          )}`
          : "", dimensionSummary })
    : t(
      "reporting.loading-defaults-to-the-current-fiscal-period",
      "Loading, defaults to the current fiscal period",
    );

  return (
    <ReportShell
      title={t("reporting.profit-and-loss", "Profit and loss")}
      subtitle={
        meta
          ? t(
            "reporting.from-date-to-to-date-excludes-closing-entries",
            "{fromDate} to {toDate} · Excludes closing entries",
            { fromDate: formatDate(meta.from_date), toDate: formatDate(meta.to_date) },
          )
          : t("reporting.defaults-to-the-current-fiscal-period", "Defaults to the current fiscal period")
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
        <Panel aria-label={t("reporting.profit-and-loss-parameters", "Profit and loss parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.profit-and-loss-parameters", "Profit and loss parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="pl-from"
              label={t("common.from", "From")}
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "pl-date-error" : undefined}
            />
            <DateField
              id="pl-to"
              label={t("common.to", "To")}
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "pl-date-error" : undefined}
            />
            <ToggleField
              id="pl-comparatives"
              label={t("reporting.show-comparatives", "Show comparatives")}
              checked={comparativesInput}
              onChange={setComparativesInput}
            />
            <ToggleField
              id="pl-show-zeros"
              label={t("reporting.show-zero-lines", "Show zero lines")}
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
                {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="profit-loss-title">
        <PanelHead
          title={t("reporting.profit-and-loss", "Profit and loss")}
          id="profit-loss-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-posted-journals-for-the-period", "Reading posted journals for the period.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-profit-and-loss-statement-could-not",
              "The profit and loss statement could not be loaded.",
            )}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: t("reporting.income-total", "Income total"),
                    value: formatMoneyGBP(data.totals.income_total),
                    testId: "pl-income-total",
                  },
                  {
                    label: t("reporting.expenses-total", "Expenses total"),
                    value: formatMoneyGBP(data.totals.expenses_total),
                    testId: "pl-expenses-total",
                  },
                  {
                    label: t("reporting.gross-profit", "Gross profit"),
                    value: formatMoneyGBP(data.totals.gross_profit ?? "0"),
                    testId: "pl-gross-profit-total",
                  },
                  {
                    label: t("reporting.profit-for-period", "Profit for period"),
                    value: formatMoneyGBP(data.totals.profit_for_period),
                    testId: "pl-profit-total",
                  },
                  ...(showComparatives
                    ? [
                        {
                          label: t("reporting.comparative-profit", "Comparative profit"),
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
              caption={t(
                "reporting.profit-and-loss-grouped-by-account-type",
                "Profit and loss grouped by account type with income, expenses and profit for the period.",
              )}
              columns={[
                {
                  key: "amount",
                  header: (
                    <>
                      {t("common.amount", "Amount")}
                      {meta ? (
                        <span className="cell-sub">
                          {t(
                            "reporting.from-date-to-to-date",
                            "{fromDate} to {toDate}",
                            { fromDate: formatDate(meta.from_date), toDate: formatDate(meta.to_date) },
                          )}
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
                            {t("reporting.comparative", "Comparative")}
                            {meta?.comparative_from_date ? (
                              <span className="cell-sub">
                                {t(
                                  "reporting.comparative-from-date-to-comparative-to-date",
                                  "{comparativeFromDate} to {comparativeToDate}",
                                  { comparativeFromDate: formatDate(meta.comparative_from_date), comparativeToDate: formatDate(meta.comparative_to_date) },
                                )}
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
              emptyTitle={t("reporting.no-data-for-period", "No data for period")}
              emptyMessage={t(
                "reporting.no-posted-revenue-or-expense-journals-in",
                "No posted revenue or expense journals in this period.",
              )}
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit={t("common.rows", "rows")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
