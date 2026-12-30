import { useState } from "react";
import { TriangleAlert } from "lucide-react";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

import {
  formatCellValue,
  formatNaturalKey,
  planCounts,
  type ExecutionPlan,
  type LoadIssueView,
  type PlanOperation,
} from "./api";
import { operationTone, operationWord } from "./import-words";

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
