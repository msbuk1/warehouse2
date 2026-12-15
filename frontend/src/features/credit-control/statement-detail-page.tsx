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
      showToast("STATEMENT PDF DOWNLOADED.");
    } catch (error) {
      setDownloadError(
        apiErrorMessage(error, "THE STATEMENT PDF COULD NOT BE DOWNLOADED."),
      );
    } finally {
      setDownloading(false);
    }
  };

  if (query.isPending && !statement) {
    return (
      <>
        <PageHeader
          title="STATEMENT"
          subtitle="LOADING STATEMENT"
          breadcrumbs={[
            { label: "SALES" },
            { label: "STATEMENTS", to: "/sales/statements" },
            { label: "DETAIL" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING STATEMENT</strong>
          READING THE STORED STATEMENT.
        </div>
      </>
    );
  }

  if (query.isError || !statement) {
    return (
      <>
        <PageHeader
          title="STATEMENT"
          subtitle="THE STATEMENT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "STATEMENTS", to: "/sales/statements" },
            { label: "DETAIL" },
          ]}
        />
        <Panel aria-labelledby="statement-load-error">
          <PanelHead title="STATEMENT" id="statement-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE STATEMENT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link
                className="btn"
                to="/sales/statements"
                search={{ runId: undefined }}
              >
                [ BACK TO STATEMENTS ]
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
    { key: "date", header: "DATE", render: (row) => row.date },
    { key: "type", header: "TYPE", render: (row) => row.type },
    { key: "reference", header: "REFERENCE", render: (row) => row.reference },
    {
      key: "due",
      header: "DUE",
      render: (row) => row.due_date ?? "—",
    },
    {
      key: "debit",
      header: "DEBIT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.debit),
    },
    {
      key: "credit",
      header: "CREDIT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.credit),
    },
    {
      key: "running",
      header: "RUNNING BALANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.running_balance),
    },
  ];

  const ageingRows: Array<[string, string]> = [
    ["CURRENT", statement.ageing.current],
    ["1–30 DAYS", statement.ageing.days_1_30],
    ["31–60 DAYS", statement.ageing.days_31_60],
    ["61–90 DAYS", statement.ageing.days_61_90],
    ["91–120 DAYS", statement.ageing.days_91_120],
    ["OVER 120 DAYS", statement.ageing.over_120],
    ["TOTAL", statement.ageing.total],
  ];

  return (
    <>
      <PageHeader
        title={`STATEMENT V${statement.version}`}
        subtitle={[
          statement.customer_name ?? statement.customer_id,
          `${statement.period_from} → ${statement.period_to}`,
        ].join(" · ")}
        breadcrumbs={[
          { label: "SALES" },
          { label: "STATEMENTS", to: "/sales/statements" },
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
              [ BACK ]
            </Link>
            <Button
              data-testid="statement-print"
              onClick={() => window.print()}
            >
              [ PRINT ]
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
              {downloading ? "[ DOWNLOADING ... ]" : "[ DOWNLOAD PDF ]"}
            </Button>
          </>
        }
      />

      {!rendered ? (
        <p className="cell-sub" data-testid="statement-pdf-hint">
          PDF AVAILABLE WHEN THE STATEMENT STATUS IS RENDERED.
        </p>
      ) : null}
      {downloadError ? (
        <div className="error-state" role="alert" data-testid="statement-download-error">
          [!] {downloadError}
        </div>
      ) : null}
      {statement.error_text ? (
        <div className="error-state" role="alert">
          [!] {statement.error_text}
        </div>
      ) : null}

      <Panel aria-labelledby="statement-meta-title">
        <PanelHead
          title="STATEMENT"
          id="statement-meta-title"
          meta={`AS AT ${statement.ageing.as_at}`}
        />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <span className="doc-meta-label">CUSTOMER</span>
            <span className="doc-meta-value">
              {statement.customer_name ?? statement.customer_id}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">ADDRESS (SNAPSHOT)</span>
            <span className="doc-meta-value">
              {addressLines.length > 0 ? addressLines.join(", ") : "—"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">PERIOD</span>
            <span className="doc-meta-value">
              {statement.period_from} → {statement.period_to}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">VERSION</span>
            <span className="doc-meta-value">V{statement.version}</span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">OPENING BALANCE</span>
            <span
              className="doc-meta-value"
              data-testid="statement-opening-balance"
            >
              {formatMoneyGBP(statement.opening_balance)}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">CLOSING BALANCE</span>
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
          title="TRANSACTIONS"
          id="statement-lines-title"
          meta={`${statement.lines.length} LINES`}
        />
        <DataTable
          columns={lineColumns}
          rows={statement.lines}
          getRowKey={(row) =>
            `${row.date}-${row.reference}-${row.type}-${row.debit}-${row.credit}`
          }
          caption="Statement transaction lines with date, type, reference, due date, debit, credit and running balance."
          emptyTitle="NO TRANSACTIONS"
          emptyMessage="NO POSTED MOVEMENTS IN THIS PERIOD."
        />
        {isPositiveDecimal(statement.credit_held_footer) ? (
          <PanelBody>
            <p data-testid="statement-credit-held">
              CREDIT HELD: {formatMoneyGBP(statement.credit_held_footer)}
            </p>
          </PanelBody>
        ) : null}
      </Panel>

      <Panel aria-labelledby="statement-ageing-title">
        <PanelHead
          title="AGEING"
          id="statement-ageing-title"
          meta={`AS AT ${statement.ageing.as_at}`}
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
