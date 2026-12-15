import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import {
  createReportExport,
  downloadReportExport,
} from "./api";
import { apiErrorMessage } from "@/features/ledger/errors";
import { reportExportStatusQueryOptions } from "./queries";

export interface ReportExportRequest {
  reportKey: string;
  /** Backend-shaped export params (page params excluded). */
  params: Record<string, unknown>;
}

export interface ReportShellProps {
  title: string;
  subtitle?: string;
  /** One-line parameter summary shown only in print. */
  printSummary: string;
  /** Parameter panel rendered above the results (filter-bar form). */
  paramsPanel?: ReactNode;
  /**
   * When non-null the header shows [ EXPORT CSV ] (the caller gates it on
   * reports:export + the report group's view scope).
   */
  exportRequest: ReportExportRequest | null;
  children: ReactNode;
}

async function downloadCsv(blob: Blob, filename: string): Promise<void> {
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
 * Export status banner: QUEUED/RUNNING while the job polls, a
 * [ DOWNLOAD ] button on success, a plain error on failure, and the
 * expired (410) wording when a download attempt finds the file gone.
 */
function ExportStatusPanel({
  reportKey,
  exportId,
}: {
  reportKey: string;
  exportId: string;
}) {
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
        `${reportKey}.csv`,
      );
      await downloadCsv(blob, filename);
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) {
        setDownloadError("THIS EXPORT HAS EXPIRED. RUN THE EXPORT AGAIN.");
      } else if (error instanceof ApiError && error.status === 409) {
        setDownloadError("THE EXPORT HAS NOT FINISHED YET.");
      } else {
        setDownloadError(
          apiErrorMessage(error, "THE EXPORT DOWNLOAD FAILED."),
        );
      }
    } finally {
      setDownloading(false);
    }
  };

  if (statusQuery.isError) {
    return (
      <div className="error-state no-print" role="alert" data-testid="report-export-status">
        [!]{" "}
        {apiErrorMessage(statusQuery.error, "THE EXPORT STATUS COULD NOT BE LOADED.")}
      </div>
    );
  }
  if (!status) {
    return (
      <div className="loading-line no-print" role="status" data-testid="report-export-status">
        EXPORT QUEUED
      </div>
    );
  }
  if (status.status === "FAILED") {
    return (
      <div className="error-state no-print" role="alert" data-testid="report-export-status">
        [!] EXPORT FAILED{status.error ? ` — ${status.error}` : "."}
      </div>
    );
  }
  if (status.status === "SUCCEEDED") {
    return (
      <div className="bulk-bar no-print" data-testid="report-export-status">
        <span>
          EXPORT READY
          {status.rows !== null ? ` · ${status.rows} ROWS` : ""}
          {status.expires_at ? ` · EXPIRES ${status.expires_at.slice(0, 10)}` : ""}
        </span>
        <span className="filter-actions">
          {downloadError ? (
            <span role="alert" data-testid="report-download-error">
              [!] {downloadError}
            </span>
          ) : null}
          <Button
            size="sm"
            disabled={downloading}
            onClick={() => void onDownload()}
            data-testid="report-export-download"
          >
            {downloading ? "[ DOWNLOADING ... ]" : "[ DOWNLOAD ]"}
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div className="loading-line no-print" role="status" data-testid="report-export-status">
      EXPORT {status.status ?? "QUEUED"}
      {status.progress !== null && status.progress !== undefined
        ? ` · ${status.progress}%`
        : ""}
    </div>
  );
}

/**
 * Shared report page frame (DESIGN.md Reports): breadcrumb + title,
 * EXPORT/PRINT actions, the parameter panel, a print-only one-line
 * parameter summary, then the results panel supplied by the page.
 * Print CSS already hides the filter bar, page actions, export banner
 * and table foot; the shell adds the collapsed header line.
 */
export function ReportShell({
  title,
  subtitle,
  printSummary,
  paramsPanel,
  exportRequest,
  children,
}: ReportShellProps) {
  const [exportId, setExportId] = useState<string | null>(null);
  const createExport = useMutation({
    mutationFn: (input: NonNullable<ReportShellProps["exportRequest"]>) =>
      createReportExport({ report_key: input.reportKey, params: input.params }),
    onSuccess: (created) => setExportId(created.export_id),
  });

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[{ label: "REPORTS", to: "/reports" }, { label: title }]}
        actions={
          <>
            {exportRequest ? (
              <Button
                disabled={createExport.isPending}
                onClick={() => createExport.mutate(exportRequest)}
                data-testid="report-export-button"
              >
                {createExport.isPending ? "[ EXPORTING ... ]" : "[ EXPORT CSV ]"}
              </Button>
            ) : null}
            <Button onClick={() => window.print()} data-testid="report-print-button">
              [ PRINT ]
            </Button>
          </>
        }
      />
      <p className="print-only" data-testid="report-print-summary">
        {title} · {printSummary}
      </p>
      {paramsPanel}
      {createExport.isError ? (
        <div className="error-state no-print" role="alert" data-testid="report-export-error">
          [!] {apiErrorMessage(createExport.error, "THE EXPORT COULD NOT BE STARTED.")}
        </div>
      ) : null}
      {exportId ? (
        <ExportStatusPanel
          reportKey={exportRequest?.reportKey ?? "report"}
          exportId={exportId}
        />
      ) : null}
      {children}
    </>
  );
}
