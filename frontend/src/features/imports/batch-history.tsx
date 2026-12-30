import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Eye, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/client";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  batchIsReversible,
  errorsCsvUrl,
  formatCellValue,
  formatNaturalKey,
  isBatchNotReversible,
  isTransactionalDefinition,
  issuesCsvUrl,
  planOf,
  reversalConflicts,
  reverseBatch,
  summaryCounts,
  summaryDocuments,
  type ImportBatch,
  type ImportDefinition,
  type ReversalConflict,
  type ReversalResponse,
} from "./api";
import {
  DocumentResultsTable,
  IssuesTable,
  PlanSummary,
  ReversalDocumentsTable,
} from "./import-views";
import { batchStatusTone } from "./import-words";
import {
  batchDocumentsQueryOptions,
  batchesQueryOptions,
  batchQueryOptions,
  importKeys,
} from "./queries";

const PAGE_SIZE = 20;
const BATCH_STATUSES = ["QUEUED", "VALIDATING", "VALIDATED", "COMMITTED", "FAILED"];

function batchStatusWord(status: string): string {
  switch (status) {
    case "QUEUED":
      return t("imports.batch-status-queued", "Queued");
    case "VALIDATING":
      return t("imports.batch-status-validating", "Validating");
    case "VALIDATED":
      return t("imports.batch-status-validated", "Validated");
    case "COMMITTED":
      return t("imports.batch-status-committed", "Committed");
    case "FAILED":
      return t("imports.batch-status-failed", "Failed");
    default:
      return status;
  }
}

function ConflictReport({ conflicts }: { conflicts: ReversalConflict[] }) {
  if (conflicts.length === 0) return null;
  const columns: DataTableColumn<ReversalConflict>[] = [
    {
      key: "key",
      header: t("imports.column-key", "Key"),
      render: (row) => formatNaturalKey(row.natural_key),
    },
    {
      key: "field",
      header: t("imports.column-field", "Field"),
      render: (row) => row.field ?? "",
    },
    {
      key: "expected",
      header: t("imports.reversal-expected", "Expected"),
      render: (row) => formatCellValue(row.expected),
    },
    {
      key: "current",
      header: t("imports.reversal-current", "Current"),
      render: (row) => formatCellValue(row.current),
    },
  ];
  const rows = conflicts.map((conflict, index) => ({
    ...conflict,
    rowKey: `${index}-${conflict.field ?? ""}-${formatNaturalKey(conflict.natural_key)}`,
  }));
  return (
    <>
      <p className="cell-sub" role="alert">
        {t(
          "imports.reversal-conflict-message",
          "Records changed since the load. Nothing was reverted.",
        )}
      </p>
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.rowKey}
        caption={t(
          "imports.reversal-conflicts-caption",
          "Fields that changed since the load and block reversal.",
        )}
      />
    </>
  );
}

function BatchDetail({
  batchId,
  definitions,
}: {
  batchId: string;
  definitions: ImportDefinition[];
}) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<ReversalConflict[]>([]);
  const [reversalResult, setReversalResult] = useState<ReversalResponse | null>(null);

  const batchQuery = useQuery(batchQueryOptions(batchId));
  const batch = batchQuery.data ?? null;
  const reversible = batch ? batchIsReversible(batch) : false;
  const plan = batch ? planOf(batch.approved_plan) : null;
  const summary = batch ? summaryCounts(batch) : { created: null, updated: null, skipped: null };
  const definition = definitions.find((item) => item.key === batch?.definition_key);
  const definitionLabel = definition?.label ?? batch?.definition_key ?? "";
  const wantsDocuments =
    batch !== null &&
    (summaryDocuments(batch).length > 0 ||
      isTransactionalDefinition(definition) ||
      (plan?.documents ?? []).length > 0);
  const documentsQuery = useQuery(batchDocumentsQueryOptions(batchId, wantsDocuments));

  const reverseMutation = useMutation({
    mutationFn: (key: string) => reverseBatch(batchId, key),
    onSuccess: async (result) => {
      setReverseOpen(false);
      setReverseError(null);
      setConflicts([]);
      setReversalResult((result.documents ?? []).length > 0 ? result : null);
      showToast(
        (result.documents ?? []).length > 0
          ? t(
              "imports.reversal-documents-done",
              "Reversed {reversed} documents. Refused {refused} documents.",
              {
                reversed: result.reversed_documents ?? 0,
                refused: result.refused_documents ?? 0,
              },
            )
          : result.reversed_rows > 0
            ? t("imports.reversal-done-rows", "Reversed {count} rows.", {
                count: result.reversed_rows,
              })
            : t("imports.reversal-done", "Batch reversed."),
      );
      await queryClient.invalidateQueries({ queryKey: importKeys.all });
    },
    onError: (error) => {
      setReversalResult(null);
      setConflicts(reversalConflicts(error));
      setReverseError(
        isBatchNotReversible(error)
          ? apiErrorMessage(
              error,
              t(
                "imports.batch-not-reversible",
                "This batch cannot be reversed because it created records.",
              ),
            )
          : apiErrorMessage(
              error,
              t("imports.reversal-failed", "The batch could not be reversed."),
            ),
      );
    },
  });

  return (
    <Panel aria-labelledby="import-batch-detail-title">
      <PanelHead
        id="import-batch-detail-title"
        title={t("imports.batch-detail-heading", "Batch detail")}
        meta={
          batch ? (
            <StatusPill tone={batchStatusTone(batch.status)}>
              {batchStatusWord(batch.status)}
            </StatusPill>
          ) : undefined
        }
      />
      <PanelBody>
        {batchQuery.isPending ? (
          <p className="cell-sub" role="status">
            {t("imports.loading-batch", "Loading batch…")}
          </p>
        ) : batchQuery.isError ? (
          <div className="error-state" role="alert">
            {apiErrorMessage(
              batchQuery.error,
              t("imports.batch-load-failed", "The batch could not be loaded."),
            )}
          </div>
        ) : batch ? (
          <div className="imports-stack">
            <dl className="kv">
              <dt>{t("imports.batch-file", "File")}</dt>
              <dd>
                <strong>{batch.file_name}</strong>
                <span className="cell-sub">{definitionLabel}</span>
              </dd>
            </dl>
            <dl className="kv">
              <dt>{t("imports.batch-actor", "Loaded by")}</dt>
              <dd>{batch.actor}</dd>
            </dl>
            <dl className="kv">
              <dt>{t("imports.batch-started", "Started")}</dt>
              <dd>{new Date(batch.started_at).toLocaleString()}</dd>
            </dl>
            {(summary.created !== null || plan) && (
              <>
                <h3>{t("imports.batch-summary-heading", "Summary")}</h3>
                {summary.created !== null ? (
                  <>
                    <dl className="kv">
                      <dt>{t("imports.plan-created", "Created")}</dt>
                      <dd>{summary.created}</dd>
                    </dl>
                    <dl className="kv">
                      <dt>{t("imports.plan-updated", "Updated")}</dt>
                      <dd>{summary.updated ?? 0}</dd>
                    </dl>
                    <dl className="kv">
                      <dt>{t("imports.plan-skipped", "Skipped")}</dt>
                      <dd>{summary.skipped ?? 0}</dd>
                    </dl>
                  </>
                ) : null}
                {plan &&
                ((plan.documents ?? []).length === 0 ||
                  (plan.operations ?? []).length > 0) ? (
                  <PlanSummary plan={plan} mode={batch.mode} />
                ) : null}
              </>
            )}
            {wantsDocuments && documentsQuery.isError ? (
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  documentsQuery.error,
                  t("imports.documents-load-failed", "The documents could not be loaded."),
                )}
              </div>
            ) : null}
            {documentsQuery.data && documentsQuery.data.length > 0 ? (
              <>
                <h3>{t("imports.documents-heading", "Documents")}</h3>
                <DocumentResultsTable documents={documentsQuery.data} />
              </>
            ) : null}
            {batch.errors.length > 0 ? (
              <>
                <h3>{t("imports.batch-errors-heading", "Errors")}</h3>
                <IssuesTable
                  issues={batch.errors.map((entry) => ({
                    kind: "INVALID_VALUE",
                    severity: "error",
                    source_row:
                      typeof entry.row === "number" ? entry.row : null,
                    field: typeof entry.column === "string" ? entry.column : "",
                    message:
                      typeof entry.message === "string" ? entry.message : "",
                    before: entry.value ?? null,
                  }))}
                />
              </>
            ) : null}
            <p className="cell-sub">
              {t(
                "imports.restore-guidance",
                "A load that is wrong beyond what reversal can fix is a restore-from-backup situation.",
              )}
            </p>
            {reverseError ? (
              <div className="error-state" role="alert">
                {reverseError}
              </div>
            ) : null}
            <ConflictReport conflicts={conflicts} />
            {reversalResult && (reversalResult.documents ?? []).length > 0 ? (
              <>
                <h3>
                  {t("imports.reversal-documents-heading", "Reversal by document")}
                </h3>
                <ReversalDocumentsTable documents={reversalResult.documents} />
              </>
            ) : null}
            <div className="imports-actions">
              <a
                className="btn"
                href={issuesCsvUrl(batch.id)}
                download
                data-testid="import-issues-download"
              >
                <Download aria-hidden="true" data-icon="inline-start" />
                {t("imports.download-issues", "Download issues CSV")}
              </a>
              <a className="btn" href={errorsCsvUrl(batch.id)} download>
                <Download aria-hidden="true" data-icon="inline-start" />
                {t("imports.download-errors", "Download errors CSV")}
              </a>
              {reversible ? (
                <Button variant="danger" onClick={() => setReverseOpen(true)}>
                  <RotateCcw aria-hidden="true" data-icon="inline-start" />
                  {t("imports.reverse-batch", "Reverse batch")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </PanelBody>
      <ConfirmDialog
        open={reverseOpen}
        title={t("imports.reverse-batch-title", "Reverse this batch?")}
        description={t(
          "imports.reverse-batch-description",
          "Changed fields will be set back to the values from before the load. If a record has changed since, nothing is reverted.",
        )}
        confirmLabel={t("imports.reverse-batch", "Reverse batch")}
        busy={reverseMutation.isPending}
        busyLabel={t("imports.reversing-batch", "Reversing…")}
        error={reverseError}
        onConfirm={() => reverseMutation.mutate(crypto.randomUUID())}
        onClose={() => setReverseOpen(false)}
      />
    </Panel>
  );
}

export interface BatchHistoryProps {
  definitions: ImportDefinition[];
  /** Controlled selection, so the load flow can open a batch detail. */
  selectedBatchId?: string | null;
  onSelectedBatchChange?: (batchId: string | null) => void;
}

export function BatchHistory({
  definitions,
  selectedBatchId,
  onSelectedBatchChange,
}: BatchHistoryProps) {
  const [internalBatchId, setInternalBatchId] = useState<string | null>(null);
  const selectBatch = onSelectedBatchChange ?? setInternalBatchId;
  const activeBatchId =
    selectedBatchId !== undefined ? selectedBatchId : internalBatchId;
  const [draftDefinition, setDraftDefinition] = useState("");
  const [draftStatus, setDraftStatus] = useState("");
  const [applied, setApplied] = useState<{ definition: string; status: string }>({
    definition: "",
    status: "",
  });
  const [page, setPage] = useState(1);

  const batchesQuery = useQuery({
    ...batchesQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      status: applied.status || undefined,
      definition: applied.definition || undefined,
    }),
    placeholderData: keepPreviousData,
  });

  const definitionLabel = (key: string) =>
    definitions.find((item) => item.key === key)?.label ?? key;

  const columns: DataTableColumn<ImportBatch>[] = [
    {
      key: "file",
      header: t("imports.history-file", "File"),
      render: (row) => (
        <>
          {row.file_name}
          <span className="cell-sub">{definitionLabel(row.definition_key)}</span>
        </>
      ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={batchStatusTone(row.status)}>
          {batchStatusWord(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "rows",
      header: t("imports.history-rows", "Rows"),
      numeric: true,
      render: (row) => row.row_count,
    },
    {
      key: "errors",
      header: t("imports.history-errors", "Errors"),
      numeric: true,
      render: (row) => row.error_count,
    },
    {
      key: "actor",
      header: t("imports.history-actor", "Loaded by"),
      render: (row) => row.actor,
    },
    {
      key: "started",
      header: t("imports.history-started", "Started"),
      render: (row) => new Date(row.started_at).toLocaleString(),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <div className="row-actions">
          <Button
            size="sm"
            aria-label={t("imports.view-batch", "View batch {name}", {
              name: row.file_name,
            })}
            onClick={() => selectBatch(row.id)}
          >
            <Eye aria-hidden="true" data-icon="inline-start" />
            {t("imports.action-view", "View")}
          </Button>
          {batchIsReversible(row) ? (
            <Button
              size="sm"
              variant="danger"
              aria-label={t("imports.reverse-batch-named", "Reverse batch {name}", {
                name: row.file_name,
              })}
              onClick={() => selectBatch(row.id)}
            >
              <RotateCcw aria-hidden="true" data-icon="inline-start" />
              {t("imports.reverse-batch-short", "Reverse")}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <>
      <Panel aria-labelledby="import-history-title">
        <PanelHead
          id="import-history-title"
          title={t("imports.history-heading", "Load history")}
          meta={
            batchesQuery.data
              ? t("imports.history-total", "{total} batches", {
                  total: batchesQuery.data.pagination.total,
                })
              : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            setApplied({ definition: draftDefinition, status: draftStatus });
            setPage(1);
          }}
        >
          <div className="filter-field">
            <Field
              label={t("imports.history-kind", "Kind of file")}
              htmlFor="import-history-definition"
            >
              <Select
                id="import-history-definition"
                value={draftDefinition}
                onChange={(event) => setDraftDefinition(event.target.value)}
              >
                <option value="">{t("imports.history-all-kinds", "All kinds")}</option>
                {definitions.map((definition) => (
                  <option key={definition.key} value={definition.key}>
                    {definition.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="filter-field">
            <Field
              label={t("common.status", "Status")}
              htmlFor="import-history-status"
            >
              <Select
                id="import-history-status"
                value={draftStatus}
                onChange={(event) => setDraftStatus(event.target.value)}
              >
                <option value="">{t("imports.history-all-statuses", "All statuses")}</option>
                {BATCH_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {batchStatusWord(status)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              type="button"
              onClick={() => {
                setDraftDefinition("");
                setDraftStatus("");
                setApplied({ definition: "", status: "" });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        <PanelBody>
          {batchesQuery.isPending ? (
            <p className="cell-sub" role="status">
              {t("imports.loading-history", "Loading history…")}
            </p>
          ) : batchesQuery.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                batchesQuery.error instanceof ApiError ? batchesQuery.error : null,
                t("imports.history-load-failed", "The history could not be loaded."),
              )}
              <div className="imports-actions">
                <Button onClick={() => void batchesQuery.refetch()}>
                  {t("common.action-retry", "Retry")}
                </Button>
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={batchesQuery.data.data}
              getRowKey={(row) => row.id}
              caption={t(
                "imports.history-caption",
                "Committed and failed loads you may view.",
              )}
              emptyTitle={t("imports.history-empty", "No loads yet")}
              emptyMessage={t(
                "imports.history-empty-message",
                "Committed loads will appear here.",
              )}
            />
          )}
        </PanelBody>
        {batchesQuery.data ? (
          <Pagination
            page={batchesQuery.data.pagination.page}
            pageSize={batchesQuery.data.pagination.page_size}
            total={batchesQuery.data.pagination.total}
            onPageChange={setPage}
            unit={t("imports.history-unit", "batches")}
          />
        ) : null}
      </Panel>
      {activeBatchId ? (
        <BatchDetail batchId={activeBatchId} definitions={definitions} />
      ) : null}
    </>
  );
}
