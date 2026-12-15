import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatDate, formatMoneyGBP, todayISODate } from "@/features/ledger/format";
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
  { key: "current", header: "CURRENT" },
  { key: "days_1_30", header: "1–30" },
  { key: "days_31_60", header: "31–60" },
  { key: "days_61_90", header: "61–90" },
  { key: "days_91_120", header: "91–120" },
  { key: "over_120", header: "120+" },
  { key: "total", header: "TOTAL" },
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
  const title = receivables ? "AGED RECEIVABLES" : "AGED PAYABLES";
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
      header: receivables ? "CUSTOMER" : "SUPPLIER",
      render: (row) => (
        <>
          {row.party_code ? <span className="sku">{row.party_code}</span> : null}{" "}
          {row.party_name ?? "—"}
          {row.control_account_code ? (
            <span className="cell-sub">
              CONTROL {row.control_account_code}
              {row.control_account_name ? ` · ${row.control_account_name}` : ""}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "nearest_due",
      header: "NEAREST DUE",
      render: (row) => formatDate(row.nearest_due_date),
    },
    {
      key: "invoices",
      header: "INVOICES",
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
          ? `AS OF ${formatDate(data.meta.as_of)} · DUE-DATE BUCKETS`
          : "DUE-DATE BUCKETS FROM POSTED INVOICES"
      }
      printSummary={
        data
          ? `AS OF ${formatDate(data.meta.as_of)} · NULL DUE ${data.meta.null_due_count} · NO CONTROL ${data.meta.no_control_count}`
          : "LOADING"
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
        <Panel aria-label={`${title} parameters`}>
          <form
            className="filter-bar"
            aria-label={`${title} parameters`}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="aged-as-of"
              label="AS OF"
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
          meta={data ? `${data.pagination.total} PARTIES` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING POSTED INVOICES BY DUE DATE." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE AGED REPORT COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <p className="page-sub" data-testid="aged-semantics-note">
                {data.meta.semantics_note}
              </p>
              <div className="form-actions" aria-label="Aged report footnotes">
                <span className="cell-sub" data-testid="aged-null-due-count">
                  NULL DUE DATE INVOICES: {data.meta.null_due_count}
                </span>
                <span className="cell-sub" data-testid="aged-no-control-count">
                  PARTY ROWS WITH NO CONTROL ACCOUNT: {data.meta.no_control_count}
                </span>
                <span className="cell-sub" data-testid="aged-tie-claimed">
                  {data.meta.tie_claimed
                    ? "RECONCILIATION TO THE TRIAL BALANCE SHOWN BELOW (AS OF TODAY)"
                    : "RECONCILIATION TO THE TRIAL BALANCE IS ONLY CLAIMED AS OF TODAY"}
                </span>
              </div>
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                `${row.control_account_id ?? "none"}:${row.party_id}`
              }
              caption={`${title} by party with due-date buckets current, 1 to 30, 31 to 60, 61 to 90, 91 to 120, over 120 days and total.`}
              emptyTitle="NO OPEN INVOICES"
              emptyMessage="NO POSTED OPEN INVOICES AT THIS DATE."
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
                    Aged totals grouped by control account.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">CONTROL ACCOUNT</th>
                      <th scope="col" className="num">INVOICES</th>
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
                unit="PARTIES"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>

      {data && tieClaimed && reconciliation ? (
        <Panel aria-labelledby="aged-reconciliation-title">
          <PanelHead
            title="RECONCILIATION TO TRIAL BALANCE"
            id="aged-reconciliation-title"
            meta={`AS OF ${formatDate(reconciliation.as_of)}`}
          />
          <div className="table-scroll" data-testid="aged-reconciliation">
            <table className="data-table">
              <caption className="sr-only">
                Aged totals reconciled per control account to the trial
                balance, with unapplied credit, debit notes and residual
                other components.
              </caption>
              <thead>
                <tr>
                  <th scope="col">CONTROL ACCOUNT</th>
                  <th scope="col" className="num">AGED TOTAL</th>
                  <th scope="col" className="num">TB BALANCE</th>
                  <th scope="col" className="num">DIFFERENCE</th>
                  <th scope="col" className="num">UNAPPLIED CREDIT</th>
                  <th scope="col" className="num">DEBIT NOTES</th>
                  <th scope="col" className="num">RESIDUAL OTHER</th>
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
                    <strong>TOTAL</strong>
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
