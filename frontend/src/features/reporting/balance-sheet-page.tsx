import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import {
  decimalEquals,
  formatDate,
  formatMoneyGBP,
  todayISODate,
} from "@/features/ledger/format";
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
import { balanceSheetQueryOptions } from "./queries";

export interface BalanceSheetSearch {
  asAt: string;
  showComparatives: boolean;
  showZeros: boolean;
  dimensionId: string;
  dimensionMode: string;
  dimensionValueId: string;
  page: number;
}

const PAGE_SIZE = 20;

export function BalanceSheetPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<BalanceSheetSearch>) {
  const [asAtInput, setAsAtInput] = useState(search.asAt || todayISODate());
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
    balanceSheetQueryOptions({
      asAt: search.asAt || undefined,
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
  const balanced = data
    ? decimalEquals(
        data.totals.total_assets,
        data.totals.total_liabilities_and_equity,
      )
    : false;

  const apply = () =>
    onSearchChange({
      asAt: asAtInput,
      showComparatives: comparativesInput,
      showZeros: showZerosInput,
      dimensionId: dimensionIdInput,
      dimensionMode: dimensionModeInput,
      dimensionValueId: dimensionModeInput === "filter" ? dimensionValueIdInput : "",
      page: 1,
    });

  const reset = () => {
    setAsAtInput(todayISODate());
    setComparativesInput(false);
    setShowZerosInput(false);
    setDimensionIdInput("");
    setDimensionModeInput("");
    setDimensionValueIdInput("");
    onSearchChange({
      asAt: "",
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
    ? t("reporting.as-at-as-at-comparative-as-at-dimension-summary", "As at {asAt}{comparativeAsAt}{dimensionSummary}", { asAt: formatDate(meta.as_at), comparativeAsAt: meta.show_comparatives && meta.comparative_as_at
          ? ` · ${t(
            "reporting.comparative-as-at-comparative-as-at",
            "Comparative as at {comparativeAsAt}",
            { comparativeAsAt: formatDate(meta.comparative_as_at) },
          )}`
          : "", dimensionSummary })
    : t("common.loading", "Loading");

  return (
    <ReportShell
      title={t("reporting.balance-sheet", "Balance sheet")}
      subtitle={
        meta
          ? t(
            "reporting.as-at-as-at-assets-liabilities-equity",
            "As at {asAt} · Assets = liabilities + equity",
            { asAt: formatDate(meta.as_at) },
          )
          : t("reporting.posted-journals-only", "Posted journals only")
      }
      printSummary={printSummary}
      exportRequest={
        canExport
          ? {
              reportKey: "balance_sheet",
              params: cleanExportParams({
                as_at: meta?.as_at ?? search.asAt,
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
        <Panel aria-label={t("reporting.balance-sheet-parameters", "Balance sheet parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.balance-sheet-parameters", "Balance sheet parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="bs-as-at"
              label={t("reporting.as-at", "As at")}
              value={asAtInput}
              onChange={setAsAtInput}
            />
            <ToggleField
              id="bs-comparatives"
              label={t("reporting.show-comparatives", "Show comparatives")}
              checked={comparativesInput}
              onChange={setComparativesInput}
            />
            <ToggleField
              id="bs-show-zeros"
              label={t("reporting.show-zero-lines", "Show zero lines")}
              checked={showZerosInput}
              onChange={setShowZerosInput}
            />
            <DimensionControls
              idPrefix="bs"
              dimensionId={dimensionIdInput}
              mode={dimensionModeInput}
              valueId={dimensionValueIdInput}
              onDimensionChange={setDimensionIdInput}
              onModeChange={setDimensionModeInput}
              onValueChange={setDimensionValueIdInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="balance-sheet-title">
        <PanelHead
          title={t("reporting.balance-sheet", "Balance sheet")}
          id="balance-sheet-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-assets-liabilities-and-equity", "Reading assets, liabilities and equity.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t("reporting.the-balance-sheet-could-not-be-loaded", "The balance sheet could not be loaded.")}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: t("reporting.total-assets", "Total assets"),
                    value: formatMoneyGBP(data.totals.total_assets),
                    testId: "bs-total-assets",
                  },
                  {
                    label: t("reporting.current-assets", "Current assets"),
                    value: formatMoneyGBP(data.totals.total_current_assets ?? "0"),
                    testId: "bs-current-assets",
                  },
                  {
                    label: t("reporting.fixed-assets", "Fixed assets"),
                    value: formatMoneyGBP(data.totals.total_fixed_assets ?? "0"),
                    testId: "bs-fixed-assets",
                  },
                  {
                    label: t("reporting.total-liabilities", "Total liabilities"),
                    value: formatMoneyGBP(data.totals.total_liabilities),
                    testId: "bs-total-liabilities",
                  },
                  {
                    label: t("reporting.current-liabilities", "Current liabilities"),
                    value: formatMoneyGBP(
                      data.totals.total_current_liabilities ?? "0",
                    ),
                    testId: "bs-current-liabilities",
                  },
                  {
                    label: t("reporting.long-term-liabilities", "Long-term liabilities"),
                    value: formatMoneyGBP(
                      data.totals.total_long_term_liabilities ?? "0",
                    ),
                    testId: "bs-long-term-liabilities",
                  },
                  {
                    label: t("reporting.total-equity", "Total equity"),
                    value: formatMoneyGBP(data.totals.total_equity),
                    testId: "bs-total-equity",
                  },
                  {
                    label: t("reporting.profit-to-date", "Profit to date"),
                    value: formatMoneyGBP(
                      data.totals.profit_for_period_to_date,
                    ),
                    testId: "bs-profit-to-date",
                  },
                  {
                    label: t("reporting.liabilities-equity", "Liabilities + equity"),
                    value: formatMoneyGBP(
                      data.totals.total_liabilities_and_equity,
                    ),
                    testId: "bs-total-ly-equity",
                  },
                  {
                    label: t("reporting.balance-check", "Balance check"),
                    value: balanced ? (
                      <StatusPill tone="success" done>
                        {t("reporting.balanced", "Balanced")}
                      </StatusPill>
                    ) : (
                      <StatusPill tone="danger">{t("reporting.out-of-balance", "Out of balance")}</StatusPill>
                    ),
                    testId: "bs-balanced",
                  },
                ]}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption={t(
                "reporting.balance-sheet-with-assets-liabilities-equity-and",
                "Balance sheet with assets, liabilities, equity and profit for the period to date inside equity.",
              )}
              columns={[
                {
                  key: "amount",
                  header: (
                    <>
                      {t("common.amount", "Amount")}
                      {meta ? (
                        <span className="cell-sub">
                          {t("common.as-at-as-at", "As at {asAt}", { asAt: formatDate(meta.as_at) })}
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
                            {meta?.comparative_as_at ? (
                              <span className="cell-sub">
                                {t(
                                  "reporting.prior-year-as-at-comparative-as-at",
                                  "Prior year as at {comparativeAsAt}",
                                  { comparativeAsAt: formatDate(meta.comparative_as_at) },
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
                  filled={{ asAt: meta?.as_at }}
                />
              )}
              emptyTitle={t("reporting.no-data-for-period", "No data for period")}
              emptyMessage={t(
                "reporting.no-posted-balance-sheet-journals-up-to",
                "No posted balance-sheet journals up to the as-at date.",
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
