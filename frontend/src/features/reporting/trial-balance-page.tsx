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
import { subtractDecimalStrings } from "@/features/inventory/format";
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
import { trialBalanceQueryOptions } from "./queries";

export interface TrialBalanceSearch {
  asAt: string;
  includeClosing: boolean;
  showZeros: boolean;
  dimensionId: string;
  dimensionMode: string;
  dimensionValueId: string;
  page: number;
}

const PAGE_SIZE = 20;

export function TrialBalancePage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<TrialBalanceSearch>) {
  const [asAtInput, setAsAtInput] = useState(search.asAt || todayISODate());
  const [includeClosingInput, setIncludeClosingInput] = useState(
    search.includeClosing,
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
    trialBalanceQueryOptions({
      asAt: search.asAt || undefined,
      includeClosing: search.includeClosing,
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
  const balanced = data
    ? decimalEquals(data.totals.total_debit, data.totals.total_credit)
    : false;

  const apply = () =>
    onSearchChange({
      asAt: asAtInput,
      includeClosing: includeClosingInput,
      showZeros: showZerosInput,
      dimensionId: dimensionIdInput,
      dimensionMode: dimensionModeInput,
      dimensionValueId: dimensionModeInput === "filter" ? dimensionValueIdInput : "",
      page: 1,
    });

  const reset = () => {
    setAsAtInput(todayISODate());
    setIncludeClosingInput(false);
    setShowZerosInput(false);
    setDimensionIdInput("");
    setDimensionModeInput("");
    setDimensionValueIdInput("");
    onSearchChange({
      asAt: "",
      includeClosing: false,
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
    ? `AS AT ${formatDate(meta.as_at)} · ${meta.include_closing ? "POST-CLOSING" : "STANDARD"} · ${meta.show_zeros ? "SHOW ZEROS" : "HIDE ZEROS"}${dimensionSummary}`
    : "LOADING";

  return (
    <ReportShell
      title="TRIAL BALANCE"
      subtitle={
        meta
          ? `AS AT ${formatDate(meta.as_at)} · ${
              meta.include_closing
                ? "POST-CLOSING (INCLUDES CLOSING ENTRIES)"
                : "STANDARD (EXCLUDES CLOSING ENTRIES)"
            }`
          : "POSTED JOURNALS ONLY"
      }
      printSummary={printSummary}
      exportRequest={
        canExport
          ? {
              reportKey: "trial_balance",
              params: cleanExportParams({
                as_at: meta?.as_at ?? search.asAt,
                include_closing: search.includeClosing,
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
        <Panel aria-label="Trial balance parameters">
          <form
            className="filter-bar"
            aria-label="Trial balance parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="tb-as-at"
              label="AS AT"
              value={asAtInput}
              onChange={setAsAtInput}
            />
            <ToggleField
              id="tb-include-closing"
              label="INCLUDE CLOSING ENTRIES"
              checked={includeClosingInput}
              onChange={setIncludeClosingInput}
            />
            <ToggleField
              id="tb-show-zeros"
              label="SHOW ZERO BALANCES"
              checked={showZerosInput}
              onChange={setShowZerosInput}
            />
            <DimensionControls
              idPrefix="tb"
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
      <Panel aria-labelledby="trial-balance-title">
        <PanelHead
          title="TRIAL BALANCE"
          id="trial-balance-title"
          meta={
            <>
              {data ? `${data.pagination.total} ROWS` : "LOADING"}
              {meta?.include_closing ? (
                <>
                  {" "}
                  <StatusPill tone="warning">POST-CLOSING</StatusPill>
                </>
              ) : null}
            </>
          }
        />
        {query.isPending ? (
          <ReportLoading label="READING POSTED JOURNALS." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE TRIAL BALANCE COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: "TOTAL DEBIT",
                    value: formatMoneyGBP(data.totals.total_debit),
                    testId: "tb-total-debit",
                  },
                  {
                    label: "TOTAL CREDIT",
                    value: formatMoneyGBP(data.totals.total_credit),
                    testId: "tb-total-credit",
                  },
                  {
                    label: "DIFFERENCE",
                    value: formatMoneyGBP(
                      subtractDecimalStrings(
                        data.totals.total_debit,
                        data.totals.total_credit,
                      ),
                    ),
                    testId: "tb-difference",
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
                    testId: "tb-balanced",
                  },
                ]}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption="Trial balance with account debit and credit totals, subtotal rows and a balance check."
              columns={[
                {
                  key: "debit",
                  header: "DEBIT",
                  value: (row) => row.debit,
                  blankZero: true,
                },
                {
                  key: "credit",
                  header: "CREDIT",
                  value: (row) => row.credit,
                  blankZero: true,
                },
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
              emptyMessage="NO POSTED JOURNALS UP TO THE AS-AT DATE."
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
