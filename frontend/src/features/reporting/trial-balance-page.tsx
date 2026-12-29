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
    ? ` · ${t(
      "reporting.dimension-dimension-code-dimension-mode",
      "Dimension {dimensionCode}, {dimensionMode}",
      { dimensionCode: meta.dimension_code, dimensionMode: meta.dimension_mode ?? "" },
    )}`
    : "";
  const printSummary = meta
    ? t(
      "reporting.as-at-as-at-value-value2-dimension-summary",
      "As at {asAt} · {value} · {value2}{dimensionSummary}",
      { asAt: formatDate(meta.as_at), value: meta.include_closing ? t("reporting.post-closing", "Post-closing") : t("reporting.standard", "Standard"), value2: meta.show_zeros ? t("reporting.show-zeros", "Show zeros") : t("reporting.hide-zeros", "Hide zeros"), dimensionSummary },
    )
    : t("common.loading", "Loading");

  return (
    <ReportShell
      title={t("reporting.trial-balance", "Trial balance")}
      subtitle={
        meta
          ? (meta.include_closing ? t(
            "reporting.as-at-as-at-post-closing-includes-closing",
            "As at {asAt} · Post-closing, includes closing entries",
            { asAt: formatDate(meta.as_at) },
          ) : t(
            "reporting.as-at-as-at-standard-excludes-closing-entries",
            "As at {asAt} · Standard, excludes closing entries",
            { asAt: formatDate(meta.as_at) },
          ))
          : t("reporting.posted-journals-only", "Posted journals only")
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
        <Panel aria-label={t("reporting.trial-balance-parameters", "Trial balance parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.trial-balance-parameters", "Trial balance parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="tb-as-at"
              label={t("reporting.as-at", "As at")}
              value={asAtInput}
              onChange={setAsAtInput}
            />
            <ToggleField
              id="tb-include-closing"
              label={t("reporting.include-closing-entries", "Include closing entries")}
              checked={includeClosingInput}
              onChange={setIncludeClosingInput}
            />
            <ToggleField
              id="tb-show-zeros"
              label={t("reporting.show-zero-balances", "Show zero balances")}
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
          title={t("reporting.trial-balance", "Trial balance")}
          id="trial-balance-title"
          meta={
            <>
              {data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
              {meta?.include_closing ? (
                <>
                  {" "}
                  <StatusPill tone="warning">{t("reporting.post-closing", "Post-closing")}</StatusPill>
                </>
              ) : null}
            </>
          }
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-posted-journals", "Reading posted journals.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t("reporting.the-trial-balance-could-not-be-loaded", "The trial balance could not be loaded.")}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: t("reporting.total-debit", "Total debit"),
                    value: formatMoneyGBP(data.totals.total_debit),
                    testId: "tb-total-debit",
                  },
                  {
                    label: t("reporting.total-credit", "Total credit"),
                    value: formatMoneyGBP(data.totals.total_credit),
                    testId: "tb-total-credit",
                  },
                  {
                    label: t("common.difference", "Difference"),
                    value: formatMoneyGBP(
                      subtractDecimalStrings(
                        data.totals.total_debit,
                        data.totals.total_credit,
                      ),
                    ),
                    testId: "tb-difference",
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
                    testId: "tb-balanced",
                  },
                ]}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption={t(
                "reporting.trial-balance-with-account-debit-and-credit",
                "Trial balance with account debit and credit totals, subtotal rows and a balance check.",
              )}
              columns={[
                {
                  key: "debit",
                  header: t("common.debit", "Debit"),
                  value: (row) => row.debit,
                  blankZero: true,
                },
                {
                  key: "credit",
                  header: t("common.credit", "Credit"),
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
              emptyTitle={t("reporting.no-data-for-period", "No data for period")}
              emptyMessage={t("reporting.no-posted-journals-up-to-the-as", "No posted journals up to the as-at date.")}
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
