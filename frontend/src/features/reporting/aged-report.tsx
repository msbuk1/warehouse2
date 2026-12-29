import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatDate, formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { t } from "@/lib/labels";
import type { AgedBucketFields, AgedRowOut } from "./api";
import { cleanExportParams } from "./format";
import { TotalsStrip } from "./gl-tree-table";
import {
  DateField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import {
  agedPayablesQueryOptions,
  agedReceivablesQueryOptions,
} from "./queries";

export interface AgedSearch {
  asOf: string;
  page: number;
}

const PAGE_SIZE = 20;

const BUCKET_COLUMNS: { key: keyof AgedBucketFields; header: string }[] = [
  { key: "current", header: t("common.current", "Current") },
  { key: "days_1_30", header: "1–30" },
  { key: "days_31_60", header: "31–60" },
  { key: "days_61_90", header: "61–90" },
  { key: "days_91_120", header: "91–120" },
  { key: "over_120", header: "120+" },
  { key: "total", header: t("common.total", "Total") },
];

export interface AgedReportPageProps extends ReportSearchProps<AgedSearch> {
  kind: "receivables" | "payables";
}

/**
 * Aged receivables/payables (one component, both routes): due-date
 * buckets per party, control-account subtotals, grand bucket totals and
 * — only when the server claims the tie (today) — the reconciliation
 * panel against the trial balance. Party rows are aggregated, so there
 * is no invoice drill in v1.
 */
export function AgedReportPage({
  kind,
  search,
  onSearchChange,
  canExport,
}: AgedReportPageProps) {
  const receivables = kind === "receivables";
  const title = receivables ? t("reporting.aged-receivables", "Aged receivables") : t("reporting.aged-payables", "Aged payables");
  const [asOfInput, setAsOfInput] = useState(search.asOf || todayISODate());

  const agedParams = {
    asOf: search.asOf || undefined,
    page: search.page,
    pageSize: PAGE_SIZE,
  };
  const receivablesQuery = useQuery({
    ...agedReceivablesQueryOptions(agedParams),
    enabled: receivables,
  });
  const payablesQuery = useQuery({
    ...agedPayablesQueryOptions(agedParams),
    enabled: !receivables,
  });
  const query = receivables ? receivablesQuery : payablesQuery;
  const data = query.data;

  const apply = () =>
    onSearchChange({ asOf: asOfInput, page: 1 });
  const reset = () => {
    setAsOfInput(todayISODate());
    onSearchChange({ asOf: "", page: 1 });
  };

  const columns: DataTableColumn<AgedRowOut>[] = [
    {
      key: "party",
      header: receivables ? t("common.customer", "Customer") : t("common.supplier", "Supplier"),
      render: (row) => (
        <>
          {row.party_code ? <span className="sku">{row.party_code}</span> : null}{" "}
          {row.party_name ?? "—"}
          {row.control_account_code ? (
            <span className="cell-sub">
              {t(
                "reporting.control-control-account-code-control-account-name",
                "Control {controlAccountCode}{controlAccountName}",
                { controlAccountCode: row.control_account_code, controlAccountName: row.control_account_name ? ` · ${row.control_account_name}` : "" },
              )}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "nearest_due",
      header: t("reporting.nearest-due", "Nearest due"),
      render: (row) => formatDate(row.nearest_due_date),
    },
    {
      key: "invoices",
      header: t("common.invoices", "Invoices"),
      numeric: true,
      render: (row) => String(row.invoice_count),
    },
    ...BUCKET_COLUMNS.map(
      (bucket): DataTableColumn<AgedRowOut> => ({
        key: bucket.key,
        header: bucket.header,
        numeric: true,
        render: (row) => formatMoneyGBP(row[bucket.key]),
      }),
    ),
  ];

  const reconciliation = data?.reconciliation;
  const tieClaimed = Boolean(data?.meta.tie_claimed && reconciliation?.tie_claimed);

  return (
    <ReportShell
      title={title}
      subtitle={
        data
          ? t(
            "reporting.as-of-as-of-due-date-buckets",
            "As of {asOf} · Due-date buckets",
            { asOf: formatDate(data.meta.as_of) },
          )
          : t("reporting.due-date-buckets-from-posted-invoices", "Due-date buckets from posted invoices")
      }
      printSummary={
        data
          ? t(
            "reporting.as-of-as-of-null-due-null-due-count-no",
            "As of {asOf} · Null due {nullDueCount} · No control {noControlCount}",
            { asOf: formatDate(data.meta.as_of), nullDueCount: data.meta.null_due_count, noControlCount: data.meta.no_control_count },
          )
          : t("common.loading", "Loading")
      }
      exportRequest={
        canExport
          ? {
              reportKey: receivables ? "aged_receivables" : "aged_payables",
              params: cleanExportParams({
                as_of: data?.meta.as_of ?? search.asOf,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label={t("reporting.title-parameters", "{title} parameters", { title })}>
          <form
            className="filter-bar"
            aria-label={t("reporting.title-parameters", "{title} parameters", { title })}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="aged-as-of"
              label={t("reporting.as-of", "As of")}
              value={asOfInput}
              onChange={setAsOfInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="aged-title">
        <PanelHead
          title={title}
          id="aged-title"
          meta={data ? t("reporting.total-parties", "{total} parties", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-posted-invoices-by-due-date", "Reading posted invoices by due date.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t("reporting.the-aged-report-could-not-be-loaded", "The aged report could not be loaded.")}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <p className="page-sub" data-testid="aged-semantics-note">
                {data.meta.semantics_note}
              </p>
              <div className="form-actions" aria-label={t("reporting.aged-report-footnotes", "Aged report footnotes")}>
                <span className="cell-sub" data-testid="aged-null-due-count">
                  {t(
                    "reporting.null-due-date-invoices-null-due-count",
                    "Null due date invoices: {nullDueCount}",
                    { nullDueCount: data.meta.null_due_count },
                  )}
                </span>
                <span className="cell-sub" data-testid="aged-no-control-count">
                  {t(
                    "reporting.party-rows-with-no-control-account-no-control-count",
                    "Party rows with no control account: {noControlCount}",
                    { noControlCount: data.meta.no_control_count },
                  )}
                </span>
                <span className="cell-sub" data-testid="aged-tie-claimed">
                  {data.meta.tie_claimed
                    ? t(
                      "reporting.reconciliation-to-the-trial-balance-shown-below",
                      "Reconciliation to the trial balance shown below, as of today",
                    )
                    : t(
                      "reporting.reconciliation-to-the-trial-balance-is-only",
                      "Reconciliation to the trial balance is only claimed as of today",
                    )}
                </span>
              </div>
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                `${row.control_account_id ?? "none"}:${row.party_id}`
              }
              caption={t(
                "reporting.title-by-party-with-due-date-buckets",
                "{title} by party with due-date buckets current, 1 to 30, 31 to 60, 61 to 90, 91 to 120, over 120 days and total.",
                { title },
              )}
              emptyTitle={t("common.no-open-invoices", "No open invoices")}
              emptyMessage={t("reporting.no-posted-open-invoices-at-this-date", "No posted open invoices at this date.")}
              tableClassName="aged-table"
            />
            <PanelBody>
              <TotalsStrip
                items={[
                  ...BUCKET_COLUMNS.map((bucket) => ({
                    label: bucket.header,
                    value: formatMoneyGBP(data.grand_total_buckets[bucket.key]),
                    testId: `aged-grand-${bucket.key}`,
                  })),
                ]}
              />
            </PanelBody>
            {data.control_totals.length > 0 ? (
              <div className="table-scroll" data-testid="aged-control-totals">
                <table className="data-table">
                  <caption className="sr-only">
                    {t("reporting.aged-totals-grouped-by-control-account", "Aged totals grouped by control account.")}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("reporting.control-account", "Control account")}</th>
                      <th scope="col" className="num">{t("common.invoices", "Invoices")}</th>
                      {BUCKET_COLUMNS.map((bucket) => (
                        <th key={bucket.key} scope="col" className="num">
                          {bucket.header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.control_totals.map((control) => (
                      <tr
                        key={control.control_account_id ?? control.control_account_code ?? "control"}
                        className="gl-row-section-total"
                      >
                        <td>
                          {control.control_account_code ? (
                            <span className="sku">{control.control_account_code}</span>
                          ) : null}{" "}
                          {control.control_account_name ?? "—"}
                        </td>
                        <td className="num">{control.invoice_count}</td>
                        {BUCKET_COLUMNS.map((bucket) => (
                          <td key={bucket.key} className="num">
                            {formatMoneyGBP(control[bucket.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit={t("reporting.parties", "parties")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>

      {data && tieClaimed && reconciliation ? (
        <Panel aria-labelledby="aged-reconciliation-title">
          <PanelHead
            title={t("reporting.reconciliation-to-trial-balance", "Reconciliation to trial balance")}
            id="aged-reconciliation-title"
            meta={t("reporting.as-of-as-of", "As of {asOf}", { asOf: formatDate(reconciliation.as_of) })}
          />
          <div className="table-scroll" data-testid="aged-reconciliation">
            <table className="data-table">
              <caption className="sr-only">
                {t(
                  "reporting.aged-totals-reconciled-per-control-account-to",
                  "Aged totals reconciled per control account to the trial balance, with unapplied credit, debit notes and residual other components.",
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t("reporting.control-account", "Control account")}</th>
                  <th scope="col" className="num">{t("reporting.aged-total", "Aged total")}</th>
                  <th scope="col" className="num">{t("reporting.tb-balance", "TB balance")}</th>
                  <th scope="col" className="num">{t("common.difference", "Difference")}</th>
                  <th scope="col" className="num">{t("reporting.unapplied-credit", "Unapplied credit")}</th>
                  <th scope="col" className="num">{t("reporting.debit-notes", "Debit notes")}</th>
                  <th scope="col" className="num">{t("reporting.residual-other", "Residual other")}</th>
                </tr>
              </thead>
              <tbody>
                {reconciliation.per_control.map((control) => (
                  <tr key={control.control_account_id}>
                    <td>
                      {control.control_account_code ? (
                        <span className="sku">{control.control_account_code}</span>
                      ) : null}{" "}
                      {control.control_account_name ?? "—"}
                    </td>
                    <td className="num">{formatMoneyGBP(control.aged_total)}</td>
                    <td className="num">{formatMoneyGBP(control.tb_balance)}</td>
                    <td className="num">{formatMoneyGBP(control.difference)}</td>
                    <td className="num">{formatMoneyGBP(control.unapplied_credit)}</td>
                    <td className="num">{formatMoneyGBP(control.debit_notes)}</td>
                    <td className="num">{formatMoneyGBP(control.residual_other)}</td>
                  </tr>
                ))}
                <tr className="gl-row-section-total">
                  <td>
                    <strong>{t("common.total", "Total")}</strong>
                  </td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_aged_total)}</td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_tb_balance)}</td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_difference)}</td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_unapplied_credit)}</td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_debit_notes)}</td>
                  <td className="num">{formatMoneyGBP(reconciliation.grand_residual_other)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </ReportShell>
  );
}
