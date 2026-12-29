import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { downloadReportExport } from "@/features/reporting/api";
import { reportExportStatusQueryOptions } from "@/features/reporting/queries";
import { ApiError } from "@/lib/api/client";
import { t, tn } from "@/lib/labels";

import { queryErrorMessage, type QueryRunOut } from "./api";
import type { QueryRunState } from "./use-query-run";

const RESULTS_PAGE_SIZE = 50;
const NUMERIC_CELL = /^-?\d+(\.\d+)?$/;

function formatCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function isNumericColumn(rows: Record<string, unknown>[], key: string): boolean {
  let seen = false;
  for (const row of rows) {
    const value = row[key];
    if (value === null || value === undefined) {
      continue;
    }
    seen = true;
    if (typeof value === "number") {
      continue;
    }
    if (typeof value === "string" && NUMERIC_CELL.test(value)) {
      continue;
    }
    return false;
  }
  return seen;
}

function ResultsGrid({ result }: { result: QueryRunOut }) {
  const [page, setPage] = useState(1);
  const numericKeys = new Set(
    result.columns.filter((key) => isNumericColumn(result.rows, key)),
  );
  const columns: DataTableColumn<{
    __key: string;
    values: Record<string, unknown>;
  }>[] = result.columns.map((key) => ({
    key,
    header: key,
    numeric: numericKeys.has(key),
    render: (row) => formatCell(row.values[key]),
  }));
  const start = (page - 1) * RESULTS_PAGE_SIZE;
  const pageRows = result.rows
    .slice(start, start + RESULTS_PAGE_SIZE)
    .map((values, index) => ({ __key: String(start + index), values }));
  return (
    <>
      <div data-testid="qw-results-table">
        <DataTable
          columns={columns}
          rows={pageRows}
          getRowKey={(row) => row.__key}
          caption={t(
            "query-writer.query-results-values-are-read-only-export",
            "Query results. Values are read-only; export to CSV for the full result.",
          )}
          emptyTitle={t("query-writer.no-rows", "No rows")}
          emptyMessage={t("query-writer.the-query-returned-no-rows", "The query returned no rows.")}
        />
      </div>
      <Pagination
        page={page}
        pageSize={RESULTS_PAGE_SIZE}
        total={result.rows.length}
        onPageChange={setPage}
        unit={t("common.rows", "rows")}
      />
    </>
  );
}

function QueryExportStatus({ exportId }: { exportId: string }) {
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const statusQuery = useQuery(reportExportStatusQueryOptions(exportId));
  const status = statusQuery.data;

  const onDownload = async () => {
    setDownloadError(null);
    setDownloading(true);
    try {
      const { blob, filename } = await downloadReportExport(
        exportId,
        `custom_query-${exportId}.csv`,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) {
        setDownloadError(t(
          "query-writer.this-export-has-expired-run-the-export",
          "This export has expired. Run the export again.",
        ));
      } else if (error instanceof ApiError && error.status === 409) {
        setDownloadError(t("query-writer.the-export-has-not-finished-yet", "The export has not finished yet."));
      } else {
        setDownloadError(
          queryErrorMessage(error, t("query-writer.the-export-could-not-be-downloaded", "The export could not be downloaded.")),
        );
      }
    } finally {
      setDownloading(false);
    }
  };

  if (statusQuery.isError) {
    return (
      <div
        className="error-state"
        role="alert"
        data-testid="qw-export-status"
      >
        {queryErrorMessage(
          statusQuery.error,
          t(
            "query-writer.the-export-status-could-not-be-loaded",
            "The export status could not be loaded.",
          ),
        )}
      </div>
    );
  }
  if (!status) {
    return (
      <div className="loading-line" role="status" data-testid="qw-export-status">
        {t("query-writer.export-queued", "Export queued")}
      </div>
    );
  }
  if (status.status === "FAILED") {
    return (
      <div
        className="error-state"
        role="alert"
        data-testid="qw-export-status"
      >
        {t(
          "query-writer.the-export-failed-error",
          "The export failed{error}",
          { error: status.error ? `: ${status.error}` : "." },
        )}
      </div>
    );
  }
  if (status.status === "SUCCEEDED") {
    return (
      <div className="bulk-bar" data-testid="qw-export-status">
        <span>
          {t("query-writer.export-ready-rows-expires-at", "Export ready{rows}{expiresAt}", { rows: status.rows !== null ? ` · ${t("common.rows-rows", "{rows} rows", { rows: status.rows })}` : "", expiresAt: status.expires_at ? ` · ${t(
            "query-writer.expires-expires-at",
            "expires {expiresAt}",
            { expiresAt: status.expires_at.slice(0, 10) },
          )}` : "" })}
        </span>
        <span className="filter-actions">
          {downloadError ? (
            <span role="alert" data-testid="qw-download-error">
              {downloadError}
            </span>
          ) : null}
          <Button
            size="sm"
            disabled={downloading}
            onClick={() => void onDownload()}
            data-testid="qw-export-download"
          >
            {downloading ? t("common.action-downloading", "Downloading…") : t("common.action-download", "Download")}
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div className="loading-line" role="status" data-testid="qw-export-status">
      {status.status === "RUNNING" ? t("query-writer.export-running", "Export running") : t("query-writer.export-queued", "Export queued")}
      {status.progress !== null && status.progress !== undefined
        ? ` · ${status.progress}%`
        : ""}
    </div>
  );
}

/** Errors, the export's progress and the rows of the last run. */
export function QueryResults({ queryRun }: { queryRun: QueryRunState }) {
  const { lastRun, runError, exportId, exportError } = queryRun;
  return (
    <>
      {exportError ? (
        <div className="error-state" role="alert" data-testid="qw-export-error">
          {exportError}
        </div>
      ) : null}
      {exportId ? <QueryExportStatus exportId={exportId} /> : null}
      {runError ? (
        <div className="error-state" role="alert" data-testid="qw-run-error">
          {runError}
        </div>
      ) : null}
      {lastRun ? (
        <>
          {lastRun.result.truncated ? (
            <div
              className="bulk-bar qw-truncated"
              role="status"
              data-testid="qw-truncation-notice"
            >
              <span className="bulk-count">
                {tn("query-writer.only-the-first-count-rows-are-shown", lastRun.result.row_count, { one: "Only the first {count} row is shown.", other: "Only the first {count} rows are shown." })}
              </span>
              <span>{t(
                "query-writer.narrow-the-query-or-export-to-csv",
                "Narrow the query, or export to CSV for the full result.",
              )}</span>
            </div>
          ) : null}
          <ResultsGrid key={lastRun.result.run_id} result={lastRun.result} />
        </>
      ) : (
        <div data-testid="qw-no-results">
          <EmptyState title={t("query-writer.no-results-yet", "No results yet")}>{t("query-writer.run-a-query-to-see-its-rows", "Run a query to see its rows here.")}</EmptyState>
        </div>
      )}
    </>
  );
}
