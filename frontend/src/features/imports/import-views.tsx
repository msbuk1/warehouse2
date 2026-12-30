import { useState } from "react";
import { TriangleAlert } from "lucide-react";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { t, tn } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

import {
  asRecord,
  formatCellValue,
  formatNaturalKey,
  planCounts,
  type ExecutionPlan,
  type ImportDocumentResult,
  type LoadIssueView,
  type PlanDocument,
  type PlanOperation,
} from "./api";
import {
  documentOutcomeTone,
  documentOutcomeWord,
  operationTone,
  operationWord,
} from "./import-words";

const PREVIEW_PAGE_SIZE = 20;

function severityTone(severity: string | undefined): StatusPillTone {
  switch (severity) {
    case "error":
      return "danger";
    case "warning":
      return "warning";
    default:
      return "muted";
  }
}

function severityWord(severity: string | undefined): string {
  switch (severity) {
    case "error":
      return t("imports.severity-error", "Error");
    case "warning":
      return t("imports.severity-warning", "Warning");
    case "info":
      return t("imports.severity-info", "Info");
    default:
      return severity ? sentenceCase(severity) : "";
  }
}

interface IssueRow {
  key: string;
  issue: LoadIssueView;
}

export function IssuesTable({ issues }: { issues: LoadIssueView[] }) {
  const [page, setPage] = useState(1);
  const rows: IssueRow[] = issues.map((issue, index) => ({
    key: `${index}-${issue.source_row ?? ""}-${issue.kind ?? ""}-${issue.field ?? ""}`,
    issue,
  }));
  const pageRows = rows.slice((page - 1) * PREVIEW_PAGE_SIZE, page * PREVIEW_PAGE_SIZE);

  const columns: DataTableColumn<IssueRow>[] = [
    {
      key: "row",
      header: t("imports.column-row", "Row"),
      numeric: true,
      render: (row) => (row.issue.source_row ?? "").toString(),
    },
    {
      key: "severity",
      header: t("imports.column-severity", "Severity"),
      render: (row) => (
        <StatusPill tone={severityTone(row.issue.severity)}>
          {severityWord(row.issue.severity)}
        </StatusPill>
      ),
    },
    {
      key: "kind",
      header: t("imports.column-kind", "Kind"),
      render: (row) => sentenceCase(row.issue.kind ?? ""),
    },
    {
      key: "field",
      header: t("imports.column-field", "Field"),
      render: (row) => row.issue.field ?? "",
    },
    {
      key: "message",
      header: t("imports.column-message", "Message"),
      render: (row) => (
        <>
          {row.issue.message ?? ""}
          {row.issue.before !== undefined && row.issue.before !== null ? (
            <span className="cell-sub">
              {t("imports.before-value", "Before: {value}", {
                value: formatCellValue(row.issue.before),
              })}
            </span>
          ) : null}
          {row.issue.after !== undefined && row.issue.after !== null ? (
            <span className="cell-sub">
              {t("imports.after-value", "After: {value}", {
                value: formatCellValue(row.issue.after),
              })}
            </span>
          ) : null}
        </>
      ),
    },
  ];

  return (
    <>
      <DataTable
        columns={columns}
        rows={pageRows}
        getRowKey={(row) => row.key}
        caption={t("imports.issues-caption", "Issues found in this file.")}
        emptyTitle={t("imports.no-issues", "No issues")}
        emptyMessage={t("imports.no-issues-message", "No issues were found.")}
      />
      {rows.length > PREVIEW_PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PREVIEW_PAGE_SIZE}
          total={rows.length}
          onPageChange={setPage}
          unit={t("imports.issues-unit", "issues")}
        />
      ) : null}
    </>
  );
}

interface DiffRow {
  key: string;
  operation: PlanOperation;
  field: string;
  before: unknown;
  after: unknown;
}

function diffRows(plan: ExecutionPlan): DiffRow[] {
  const rows: DiffRow[] = [];
  (plan.operations ?? []).forEach((operation, index) => {
    const before = operation.before ?? {};
    const after = operation.after ?? {};
    const fields = Object.keys(before);
    if (fields.length > 0) {
      fields.forEach((field) => {
        rows.push({
          key: `${index}-${operation.source_row ?? ""}-${field}`,
          operation,
          field,
          before: before[field],
          after: after[field],
        });
      });
    } else {
      rows.push({
        key: `${index}-${operation.source_row ?? ""}-row`,
        operation,
        field: "",
        before: undefined,
        after: operation.values,
      });
    }
  });
  return rows;
}

export function PlanSummary({
  plan,
  mode,
}: {
  plan: ExecutionPlan | null;
  mode?: string;
}) {
  const [page, setPage] = useState(1);
  if (!plan) return null;
  const counts = planCounts(plan);
  const rows = diffRows(plan);
  const pageRows = rows.slice((page - 1) * PREVIEW_PAGE_SIZE, page * PREVIEW_PAGE_SIZE);
  const createsInChange =
    counts.create > 0 && (mode === "UPDATE" || mode === "UPSERT");

  const columns: DataTableColumn<DiffRow>[] = [
    {
      key: "row",
      header: t("imports.column-row", "Row"),
      numeric: true,
      render: (row) => (row.operation.source_row ?? "").toString(),
    },
    {
      key: "operation",
      header: t("imports.column-operation", "Operation"),
      render: (row) => (
        <StatusPill tone={operationTone(row.operation.operation)}>
          {operationWord(row.operation.operation)}
        </StatusPill>
      ),
    },
    {
      key: "key",
      header: t("imports.column-key", "Key"),
      render: (row) => formatNaturalKey(row.operation.natural_key),
    },
    {
      key: "field",
      header: t("imports.column-field", "Field"),
      render: (row) => row.field,
    },
    {
      key: "before",
      header: t("imports.column-before", "Before"),
      render: (row) => formatCellValue(row.before),
    },
    {
      key: "after",
      header: t("imports.column-after", "After"),
      render: (row) =>
        row.field ? formatCellValue(row.after) : formatCellValue(row.after),
    },
  ];

  return (
    <div data-testid="import-plan-summary">
      <dl className="kv">
        <dt>{t("imports.plan-created", "Created")}</dt>
        <dd>{counts.create}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.plan-updated", "Updated")}</dt>
        <dd>{counts.update}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.plan-skipped", "Skipped")}</dt>
        <dd>{counts.skip}</dd>
      </dl>
      {createsInChange ? (
        <p className="import-warning" role="status" data-testid="import-plan-create-warning">
          <TriangleAlert aria-hidden="true" data-icon="inline-start" />
          {t(
            "imports.plan-creates-warning",
            "This plan creates records. A batch that creates records cannot be reversed.",
          )}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <>
          <DataTable
            columns={columns}
            rows={pageRows}
            getRowKey={(row) => row.key}
            caption={t(
              "imports.plan-caption",
              "Planned operations with before and after values.",
            )}
            emptyTitle={t("imports.no-planned-rows", "No planned rows")}
            emptyMessage={t(
              "imports.no-planned-rows-message",
              "The plan contains no rows.",
            )}
          />
          {rows.length > PREVIEW_PAGE_SIZE ? (
            <Pagination
              page={page}
              pageSize={PREVIEW_PAGE_SIZE}
              total={rows.length}
              onPageChange={setPage}
              unit={t("imports.plan-rows-unit", "rows")}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function issueLine(issue: Record<string, unknown>): string {
  const message =
    typeof issue.message === "string" && issue.message.length > 0
      ? issue.message
      : sentenceCase(typeof issue.kind === "string" ? issue.kind : "");
  const row = issue.source_row ?? issue.row;
  if (typeof row === "number" && message.length > 0) {
    return t("imports.issue-row-message", "Row {row}: {message}", {
      row,
      message,
    });
  }
  return message;
}

function detailText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") return formatCellValue(value);
  const record = asRecord(value);
  for (const field of ["message", "error", "reason", "status"]) {
    const text = record[field];
    if (typeof text === "string" && text.length > 0) return text;
  }
  return formatCellValue(value);
}

interface PlanDocumentRow {
  key: string;
  document: PlanDocument;
  rowCount: number;
  issueCount: number;
}

/** Per-document preview from a validated transactional plan (DL-07). */
export function PlanDocumentsTable({
  documents,
  issues,
}: {
  documents: PlanDocument[];
  issues: LoadIssueView[];
}) {
  const [page, setPage] = useState(1);
  const rows: PlanDocumentRow[] = documents.map((document, index) => {
    const sourceRows = new Set(document.source_rows ?? []);
    return {
      key: `${index}-${document.group_key ?? ""}`,
      document,
      rowCount: sourceRows.size,
      issueCount: issues.filter(
        (issue) => issue.source_row !== null && issue.source_row !== undefined && sourceRows.has(issue.source_row),
      ).length,
    };
  });
  const pageRows = rows.slice((page - 1) * PREVIEW_PAGE_SIZE, page * PREVIEW_PAGE_SIZE);

  const columns: DataTableColumn<PlanDocumentRow>[] = [
    {
      key: "document",
      header: t("imports.column-document", "Document"),
      render: (row) => row.document.group_key ?? "",
    },
    {
      key: "rows",
      header: t("imports.column-rows", "Rows"),
      numeric: true,
      render: (row) => row.rowCount,
    },
    {
      key: "issues",
      header: t("imports.column-issues", "Issues"),
      numeric: true,
      render: (row) => row.issueCount,
    },
  ];

  return (
    <div data-testid="import-plan-documents">
      <DataTable
        columns={columns}
        rows={pageRows}
        getRowKey={(row) => row.key}
        caption={t(
          "imports.plan-documents-caption",
          "Documents in this file, with their row and issue counts.",
        )}
        emptyTitle={t("imports.no-plan-documents", "No documents")}
        emptyMessage={t(
          "imports.no-plan-documents-message",
          "The plan contains no documents.",
        )}
      />
      {rows.length > PREVIEW_PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PREVIEW_PAGE_SIZE}
          total={rows.length}
          onPageChange={setPage}
          unit={t("imports.plan-documents-unit", "documents")}
        />
      ) : null}
    </div>
  );
}

/** Persisted per-document outcomes of a transactional batch (DL-07). */
export function DocumentResultsTable({
  documents,
}: {
  documents: ImportDocumentResult[];
}) {
  const [page, setPage] = useState(1);
  const pageRows = documents.slice(
    (page - 1) * PREVIEW_PAGE_SIZE,
    page * PREVIEW_PAGE_SIZE,
  );

  const columns: DataTableColumn<ImportDocumentResult>[] = [
    {
      key: "document",
      header: t("imports.column-document", "Document"),
      render: (row) => (
        <>
          {row.document_group_key}
          {row.document_number ? (
            <span className="cell-sub">
              {t("imports.document-number", "Document {number}", {
                number: row.document_number,
              })}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "outcome",
      header: t("imports.column-outcome", "Outcome"),
      render: (row) => (
        <StatusPill tone={documentOutcomeTone(row.outcome)}>
          {documentOutcomeWord(row.outcome)}
        </StatusPill>
      ),
    },
    {
      key: "rows",
      header: t("imports.column-rows", "Rows"),
      numeric: true,
      render: (row) => row.rows.length,
    },
    {
      key: "issues",
      header: t("imports.column-issues", "Issues"),
      render: (row) => {
        const issues = row.issues.map((issue) => asRecord(issue));
        return (
          <>
            {tn("imports.document-issue-count", issues.length, {
              one: "{count} issue",
              other: "{count} issues",
            })}
            {issues.map((issue, index) => {
              const severity =
                typeof issue.severity === "string" ? issue.severity : undefined;
              const kind =
                typeof issue.kind === "string" && issue.kind
                  ? sentenceCase(issue.kind)
                  : "";
              return (
                <span className="cell-sub" key={`${index}-${issueLine(issue)}`}>
                  {severity ? (
                    <StatusPill tone={severityTone(severity)}>
                      {severityWord(severity)}
                    </StatusPill>
                  ) : null}
                  <span>{[kind, issueLine(issue)].filter(Boolean).join(" · ")}</span>
                </span>
              );
            })}
          </>
        );
      },
    },
    {
      key: "reversal",
      header: t("imports.column-reversal", "Reversal"),
      render: (row) => detailText(row.reversal_outcome),
    },
  ];

  return (
    <div data-testid="import-batch-documents">
      <DataTable
        columns={columns}
        rows={pageRows}
        getRowKey={(row) => row.id}
        caption={t(
          "imports.batch-documents-caption",
          "Per-document outcomes for this batch.",
        )}
        emptyTitle={t("imports.no-batch-documents", "No documents")}
        emptyMessage={t(
          "imports.no-batch-documents-message",
          "This batch has no document results.",
        )}
      />
      {documents.length > PREVIEW_PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PREVIEW_PAGE_SIZE}
          total={documents.length}
          onPageChange={setPage}
          unit={t("imports.plan-documents-unit", "documents")}
        />
      ) : null}
    </div>
  );
}

interface ReversalDocumentRow {
  key: string;
  entry: Record<string, unknown>;
}

/** Per-document outcomes from a transactional reversal response (DL-07). */
export function ReversalDocumentsTable({
  documents,
}: {
  documents: Record<string, unknown>[];
}) {
  const [page, setPage] = useState(1);
  const rows: ReversalDocumentRow[] = documents.map((entry, index) => ({
    key: `${index}-${typeof entry.group_key === "string" ? entry.group_key : ""}`,
    entry,
  }));
  const pageRows = rows.slice((page - 1) * PREVIEW_PAGE_SIZE, page * PREVIEW_PAGE_SIZE);

  const columns: DataTableColumn<ReversalDocumentRow>[] = [
    {
      key: "document",
      header: t("imports.column-document", "Document"),
      render: (row) => (
        <>
          {typeof row.entry.group_key === "string" ? row.entry.group_key : ""}
          {typeof row.entry.document_number === "string" && row.entry.document_number ? (
            <span className="cell-sub">
              {t("imports.document-number", "Document {number}", {
                number: row.entry.document_number,
              })}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "outcome",
      header: t("imports.column-outcome", "Outcome"),
      render: (row) => (
        <StatusPill
          tone={documentOutcomeTone(
            typeof row.entry.outcome === "string" ? row.entry.outcome : undefined,
          )}
        >
          {documentOutcomeWord(
            typeof row.entry.outcome === "string" ? row.entry.outcome : undefined,
          )}
        </StatusPill>
      ),
    },
    {
      key: "detail",
      header: t("imports.column-detail", "Detail"),
      render: (row) => detailText(row.entry.detail ?? row.entry.reversal_outcome),
    },
  ];

  return (
    <div data-testid="import-reversal-documents">
      <DataTable
        columns={columns}
        rows={pageRows}
        getRowKey={(row) => row.key}
        caption={t(
          "imports.reversal-documents-caption",
          "Per-document reversal outcomes.",
        )}
        emptyTitle={t("imports.no-reversal-documents", "No documents")}
        emptyMessage={t(
          "imports.no-reversal-documents-message",
          "The reversal reported no documents.",
        )}
      />
      {rows.length > PREVIEW_PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={PREVIEW_PAGE_SIZE}
          total={rows.length}
          onPageChange={setPage}
          unit={t("imports.plan-documents-unit", "documents")}
        />
      ) : null}
    </div>
  );
}
