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
      showToast("Statement PDF downloaded.");
    } catch (error) {
      setDownloadError(
        apiErrorMessage(error, "The statement PDF could not be downloaded."),
      );
    } finally {
      setDownloading(false);
    }
  };

  if (query.isPending && !statement) {
    return (
      <>
        <PageHeader
          title="Statement"
          subtitle="Loading statement"
          breadcrumbs={[
            { label: "Sales" },
            { label: "Statements", to: "/sales/statements" },
            { label: "Detail" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading statement</strong>
          Reading the stored statement.
        </div>
      </>
    );
  }

  if (query.isError || !statement) {
    return (
      <>
        <PageHeader
          title="Statement"
          subtitle="The statement could not be loaded"
          breadcrumbs={[
            { label: "Sales" },
            { label: "Statements", to: "/sales/statements" },
            { label: "Detail" },
          ]}
        />
        <Panel aria-labelledby="statement-load-error">
          <PanelHead title="Statement" id="statement-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The statement could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link
                className="btn"
                to="/sales/statements"
                search={{ runId: undefined }}
              >
                Back to statements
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
    { key: "date", header: "Date", render: (row) => row.date },
    { key: "type", header: "Type", render: (row) => sentenceCase(row.type) },
    { key: "reference", header: "Reference", render: (row) => row.reference },
    {
      key: "due",
      header: "Due",
      render: (row) => row.due_date ?? "—",
    },
    {
      key: "debit",
      header: "Debit",
      numeric: true,
      render: (row) => formatMoneyGBP(row.debit),
    },
    {
      key: "credit",
      header: "Credit",
      numeric: true,
      render: (row) => formatMoneyGBP(row.credit),
    },
    {
      key: "running",
      header: "Running balance",
      numeric: true,
      render: (row) => formatMoneyGBP(row.running_balance),
    },
  ];

  const ageingRows: Array<[string, string]> = [
    ["Current", statement.ageing.current],
    ["1–30 days", statement.ageing.days_1_30],
    ["31–60 days", statement.ageing.days_31_60],
    ["61–90 days", statement.ageing.days_61_90],
    ["91–120 days", statement.ageing.days_91_120],
    ["Over 120 days", statement.ageing.over_120],
    ["Total", statement.ageing.total],
  ];

  return (
    <>
      <PageHeader
        title={`Statement V${statement.version}`}
        subtitle={[
          statement.customer_name ?? statement.customer_id,
          `${statement.period_from} → ${statement.period_to}`,
        ].join(" · ")}
        breadcrumbs={[
          { label: "Sales" },
          { label: "Statements", to: "/sales/statements" },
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
              Back
            </Link>
            <Button
              data-testid="statement-print"
              onClick={() => window.print()}
            >
              Print
            </Button>
            <Button
              variant="primary"
              data-testid="statement-download"
              disabled={!rendered || downloading}
              onClick={() => void handleDownload()}
              title={
                rendered
                  ? "Download the rendered statement PDF"
                  : "The PDF is available once the statement has rendered"
              }
            >
              {downloading ? "Downloading…" : "Download PDF"}
            </Button>
          </>
        }
      />

      {!rendered ? (
        <p className="cell-sub" data-testid="statement-pdf-hint">
          PDF available when the statement status is rendered.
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
          title="Statement"
          id="statement-meta-title"
          meta={`As at ${statement.ageing.as_at}`}
        />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Customer</span>
            <span className="doc-meta-value">
              {statement.customer_name ?? statement.customer_id}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Address when issued</span>
            <span className="doc-meta-value">
              {addressLines.length > 0 ? addressLines.join(", ") : "—"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Period</span>
            <span className="doc-meta-value">
              {statement.period_from} → {statement.period_to}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Version</span>
            <span className="doc-meta-value">V{statement.version}</span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Opening balance</span>
            <span
              className="doc-meta-value"
              data-testid="statement-opening-balance"
            >
              {formatMoneyGBP(statement.opening_balance)}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Closing balance</span>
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
          title="Transactions"
          id="statement-lines-title"
          meta={`${statement.lines.length} lines`}
        />
        <DataTable
          columns={lineColumns}
          rows={statement.lines}
          getRowKey={(row) =>
            `${row.date}-${row.reference}-${row.type}-${row.debit}-${row.credit}`
          }
          caption="Statement transaction lines with date, type, reference, due date, debit, credit and running balance."
          emptyTitle="No transactions"
          emptyMessage="No posted movements in this period."
        />
        {isPositiveDecimal(statement.credit_held_footer) ? (
          <PanelBody>
            <p data-testid="statement-credit-held">
              Credit held: {formatMoneyGBP(statement.credit_held_footer)}
            </p>
          </PanelBody>
        ) : null}
      </Panel>

      <Panel aria-labelledby="statement-ageing-title">
        <PanelHead
          title="Ageing"
          id="statement-ageing-title"
          meta={`As at ${statement.ageing.as_at}`}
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
