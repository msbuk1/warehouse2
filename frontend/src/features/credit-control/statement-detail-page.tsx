import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatMoneyGBP, isPositiveDecimal } from "@/features/ledger/format";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import {
  downloadStatementPdf,
  type StatementDetailOut,
  type StatementLineOut,
} from "./api";
import { statementStatusTone } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { statementQueryOptions } from "./queries";

export interface StatementDetailPageProps {
  statementId: string;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Stored statement detail (feature 25): customer/address snapshot,
 * period balances, transaction lines, ageing buckets, the credit-held
 * footer line when the customer is on hold, and the rendered PDF
 * download (disabled until RENDERED).
 */
export function StatementDetailPage({ statementId }: StatementDetailPageProps) {
  const { showToast } = useToast();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const query = useQuery(statementQueryOptions(statementId));
  const statement: StatementDetailOut | undefined = query.data;

  const handleDownload = async () => {
    if (!statement || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const { blob, filename } = await downloadStatementPdf(statement.id);
      triggerDownload(blob, filename);
      showToast(t("credit-control.statement-pdf-downloaded", "Statement PDF downloaded."));
    } catch (error) {
      setDownloadError(
        apiErrorMessage(error, t(
          "credit-control.the-statement-pdf-could-not-be-downloaded",
          "The statement PDF could not be downloaded.",
        )),
      );
    } finally {
      setDownloading(false);
    }
  };

  if (query.isPending && !statement) {
    return (
      <>
        <PageHeader
          title={t("credit-control.statement", "Statement")}
          subtitle={t("credit-control.loading-statement", "Loading statement")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("credit-control.statements", "Statements"), to: "/sales/statements" },
            { label: t("credit-control.detail", "Detail") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("credit-control.loading-statement", "Loading statement")}</strong>
          {t("credit-control.reading-the-stored-statement", "Reading the stored statement.")}
        </div>
      </>
    );
  }

  if (query.isError || !statement) {
    return (
      <>
        <PageHeader
          title={t("credit-control.statement", "Statement")}
          subtitle={t("credit-control.the-statement-could-not-be-loaded", "The statement could not be loaded")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("credit-control.statements", "Statements"), to: "/sales/statements" },
            { label: t("credit-control.detail", "Detail") },
          ]}
        />
        <Panel aria-labelledby="statement-load-error">
          <PanelHead title={t("credit-control.statement", "Statement")} id="statement-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("credit-control.the-statement-could-not-be-loaded-2", "The statement could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link
                className="btn"
                to="/sales/statements"
                search={{ runId: undefined }}
              >
                {t("credit-control.back-to-statements", "Back to statements")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const rendered = statement.status === "RENDERED";
  const addressLines = [
    statement.customer_address_line1,
    statement.customer_address_line2,
    statement.customer_city,
    statement.customer_county,
    statement.customer_postcode,
    statement.customer_country_code,
  ].filter(Boolean) as string[];

  const lineColumns: DataTableColumn<StatementLineOut>[] = [
    { key: "date", header: t("common.date", "Date"), render: (row) => row.date },
    { key: "type", header: t("common.type", "Type"), render: (row) => sentenceCase(row.type) },
    { key: "reference", header: t("common.reference", "Reference"), render: (row) => row.reference },
    {
      key: "due",
      header: t("credit-control.due", "Due"),
      render: (row) => row.due_date ?? "—",
    },
    {
      key: "debit",
      header: t("common.debit", "Debit"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.debit),
    },
    {
      key: "credit",
      header: t("common.credit", "Credit"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.credit),
    },
    {
      key: "running",
      header: t("credit-control.running-balance", "Running balance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.running_balance),
    },
  ];

  const ageingRows: Array<[string, string]> = [
    [t("credit-control.ageing-current", "Current"), statement.ageing.current],
    [t("credit-control.ageing-1-30-days", "1–30 days"), statement.ageing.days_1_30],
    [t("credit-control.ageing-31-60-days", "31–60 days"), statement.ageing.days_31_60],
    [t("credit-control.ageing-61-90-days", "61–90 days"), statement.ageing.days_61_90],
    [t("credit-control.ageing-91-120-days", "91–120 days"), statement.ageing.days_91_120],
    [t("credit-control.over-120-days", "Over 120 days"), statement.ageing.over_120],
    [t("credit-control.ageing-total", "Total"), statement.ageing.total],
  ];

  return (
    <>
      <PageHeader
        title={t("credit-control.statement-v-version", "Statement V{version}", { version: statement.version })}
        subtitle={[
          statement.customer_name ?? statement.customer_id,
          `${statement.period_from} → ${statement.period_to}`,
        ].join(" · ")}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("credit-control.statements", "Statements"), to: "/sales/statements" },
          { label: `V${statement.version}` },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={statementStatusTone(statement.status)}>
                {statement.status}
              </StatusPill>
            </span>
            <Link
              className="btn"
              to="/sales/statements"
              search={{ runId: undefined }}
            >
              {t("common.back", "Back")}
            </Link>
            <Button
              data-testid="statement-print"
              onClick={() => window.print()}
            >
              {t("common.action-print", "Print")}
            </Button>
            <Button
              variant="primary"
              data-testid="statement-download"
              disabled={!rendered || downloading}
              onClick={() => void handleDownload()}
              title={
                rendered
                  ? t("credit-control.download-the-rendered-statement-pdf", "Download the rendered statement PDF")
                  : t(
                    "credit-control.the-pdf-is-available-once-the-statement",
                    "The PDF is available once the statement has rendered",
                  )
              }
            >
              {downloading ? t("common.action-downloading", "Downloading…") : t("credit-control.download-pdf", "Download PDF")}
            </Button>
          </>
        }
      />

      {!rendered ? (
        <p className="cell-sub" data-testid="statement-pdf-hint">
          {t(
            "credit-control.pdf-available-when-the-statement-status-is",
            "PDF available when the statement status is rendered.",
          )}
        </p>
      ) : null}
      {downloadError ? (
        <div className="error-state" role="alert" data-testid="statement-download-error">
          {downloadError}
        </div>
      ) : null}
      {statement.error_text ? (
        <div className="error-state" role="alert">
          {statement.error_text}
        </div>
      ) : null}

      <Panel aria-labelledby="statement-meta-title">
        <PanelHead
          title={t("credit-control.statement", "Statement")}
          id="statement-meta-title"
          meta={t("common.as-at-as-at", "As at {asAt}", { asAt: statement.ageing.as_at })}
        />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("common.customer", "Customer")}</span>
            <span className="doc-meta-value">
              {statement.customer_name ?? statement.customer_id}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("credit-control.address-when-issued", "Address when issued")}</span>
            <span className="doc-meta-value">
              {addressLines.length > 0 ? addressLines.join(", ") : "—"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("common.period", "Period")}</span>
            <span className="doc-meta-value">
              {statement.period_from} → {statement.period_to}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("common.version", "Version")}</span>
            <span className="doc-meta-value">V{statement.version}</span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("common.opening-balance", "Opening balance")}</span>
            <span
              className="doc-meta-value"
              data-testid="statement-opening-balance"
            >
              {formatMoneyGBP(statement.opening_balance)}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("credit-control.closing-balance", "Closing balance")}</span>
            <span
              className="doc-meta-value"
              data-testid="statement-closing-balance"
            >
              {formatMoneyGBP(statement.closing_balance)}
            </span>
          </div>
        </div>
      </Panel>

      <Panel aria-labelledby="statement-lines-title">
        <PanelHead
          title={t("credit-control.transactions", "Transactions")}
          id="statement-lines-title"
          meta={t("credit-control.lines-lines", "{lines} lines", { lines: statement.lines.length })}
        />
        <DataTable
          columns={lineColumns}
          rows={statement.lines}
          getRowKey={(row) =>
            `${row.date}-${row.reference}-${row.type}-${row.debit}-${row.credit}`
          }
          caption={t(
            "credit-control.statement-transaction-lines-with-date-type-reference",
            "Statement transaction lines with date, type, reference, due date, debit, credit and running balance.",
          )}
          emptyTitle={t("credit-control.no-transactions", "No transactions")}
          emptyMessage={t("credit-control.no-posted-movements-in-this-period", "No posted movements in this period.")}
        />
        {isPositiveDecimal(statement.credit_held_footer) ? (
          <PanelBody>
            <p data-testid="statement-credit-held">
              {t(
                "credit-control.credit-held-credit-held-footer",
                "Credit held: {creditHeldFooter}",
                { creditHeldFooter: formatMoneyGBP(statement.credit_held_footer) },
              )}
            </p>
          </PanelBody>
        ) : null}
      </Panel>

      <Panel aria-labelledby="statement-ageing-title">
        <PanelHead
          title={t("credit-control.ageing", "Ageing")}
          id="statement-ageing-title"
          meta={t("common.as-at-as-at", "As at {asAt}", { asAt: statement.ageing.as_at })}
        />
        <PanelBody>
          <dl data-testid="statement-ageing">
            {ageingRows.map(([label, amount]) => (
              <div className="kv" key={label}>
                <dt>{label}</dt>
                <dd>{formatMoneyGBP(amount)}</dd>
              </div>
            ))}
          </dl>
        </PanelBody>
      </Panel>
    </>
  );
}
