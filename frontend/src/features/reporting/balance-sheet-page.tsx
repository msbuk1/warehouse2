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
    ? ` · DIMENSION ${meta.dimension_code} (${meta.dimension_mode ?? ""})`
    : "";
  const printSummary = meta
    ? `AS AT ${formatDate(meta.as_at)}${
        meta.show_comparatives && meta.comparative_as_at
          ? ` · COMPARATIVE AS AT ${formatDate(meta.comparative_as_at)}`
          : ""
      }${dimensionSummary}`
    : "LOADING";

  return (
    <ReportShell
      title="BALANCE SHEET"
      subtitle={
        meta
          ? `AS AT ${formatDate(meta.as_at)} · ASSETS = LIABILITIES + EQUITY`
          : "POSTED JOURNALS ONLY"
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
        <Panel aria-label="Balance sheet parameters">
          <form
            className="filter-bar"
            aria-label="Balance sheet parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="bs-as-at"
              label="AS AT"
              value={asAtInput}
              onChange={setAsAtInput}
            />
            <ToggleField
              id="bs-comparatives"
              label="SHOW COMPARATIVES"
              checked={comparativesInput}
              onChange={setComparativesInput}
            />
            <ToggleField
              id="bs-show-zeros"
              label="SHOW ZERO LINES"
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
          title="BALANCE SHEET"
          id="balance-sheet-title"
          meta={data ? `${data.pagination.total} ROWS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING ASSETS, LIABILITIES AND EQUITY." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE BALANCE SHEET COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: "TOTAL ASSETS",
                    value: formatMoneyGBP(data.totals.total_assets),
                    testId: "bs-total-assets",
                  },
                  {
                    label: "TOTAL LIABILITIES",
                    value: formatMoneyGBP(data.totals.total_liabilities),
                    testId: "bs-total-liabilities",
                  },
                  {
                    label: "TOTAL EQUITY",
                    value: formatMoneyGBP(data.totals.total_equity),
                    testId: "bs-total-equity",
                  },
                  {
                    label: "PROFIT TO DATE",
                    value: formatMoneyGBP(
                      data.totals.profit_for_period_to_date,
                    ),
                    testId: "bs-profit-to-date",
                  },
                  {
                    label: "LIABILITIES + EQUITY",
                    value: formatMoneyGBP(
                      data.totals.total_liabilities_and_equity,
                    ),
                    testId: "bs-total-ly-equity",
                  },
                  {
                    label: "BALANCE CHECK",
                    value: balanced ? (
                      <StatusPill tone="success" done>
                        BALANCED
                      </StatusPill>
                    ) : (
                      <StatusPill tone="danger">OUT OF BALANCE</StatusPill>
                    ),
                    testId: "bs-balanced",
                  },
                ]}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption="Balance sheet with assets, liabilities, equity and profit for the period to date inside equity."
              columns={[
                {
                  key: "amount",
                  header: (
                    <>
                      AMOUNT
                      {meta ? (
                        <span className="cell-sub">
                          AS AT {formatDate(meta.as_at)}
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
                            {meta?.comparative_as_at ? (
                              <span className="cell-sub">
                                PRIOR YEAR AS AT{" "}
                                {formatDate(meta.comparative_as_at)}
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
              emptyTitle="NO DATA FOR PERIOD"
              emptyMessage="NO POSTED BALANCE-SHEET JOURNALS UP TO THE AS-AT DATE."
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
