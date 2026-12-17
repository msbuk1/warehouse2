import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { downloadReportExport } from "@/features/reporting/api";
import { reportExportStatusQueryOptions } from "@/features/reporting/queries";
import { ApiError } from "@/lib/api/client";
import {
  viewCubeFor,
  createQueryExport,
  createSavedQuery,
  deleteSavedQuery,
  extractPlaceholders,
  queryErrorMessage,
  runQuery,
  shareSavedQuery,
  updateSavedQuery,
  type BuilderDefinition,
  type QueryExportCreate,
  type QueryMode,
  type QueryRunCreate,
  type QueryRunHistoryOut,
  type QueryRunOut,
  type QuerySchemaOut,
  type SavedQueryCreate,
  type SavedQueryOut,
  type SavedQueryUpdate,
} from "./api";
import {
  emptyBuilderState,
  fromBuilderDefinition,
  toBuilderDefinition,
  validateBuilderState,
  type BuilderState,
} from "./builder";
import { BuilderPanel } from "./builder-panel";
import {
  queryRunsQueryOptions,
  querySchemaQueryOptions,
  queryWriterKeys,
  savedQueriesQueryOptions,
} from "./queries";
import { SqlEditor } from "./sql-editor";

export interface QueryWriterPageProps {
  canRun: boolean;
  canSave: boolean;
  canManage: boolean;
  userId: string;
}

const FALLBACK_LIMITS = { default_limit: 1000, max_limit: 5000, timeout_ms: 30000 };
const RESULTS_PAGE_SIZE = 50;
const NUMERIC_CELL = /^-?\d+(\.\d+)?$/;

function formatTimestamp(iso: string): string {
  return iso.replace("T", " ").slice(0, 16);
}

function outcomeTone(outcome: string): StatusPillTone {
  if (outcome === "SUCCEEDED") {
    return "success";
  }
  if (outcome === "BLOCKED" || outcome === "TIMEOUT") {
    return "warning";
  }
  return "danger";
}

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
          caption="Query results. Values are read-only; export to CSV for the full result."
          emptyTitle="NO ROWS"
          emptyMessage="THE QUERY RETURNED NO ROWS."
        />
      </div>
      <Pagination
        page={page}
        pageSize={RESULTS_PAGE_SIZE}
        total={result.rows.length}
        onPageChange={setPage}
        unit="ROWS"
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
        setDownloadError("THIS EXPORT HAS EXPIRED. RUN THE EXPORT AGAIN.");
      } else if (error instanceof ApiError && error.status === 409) {
        setDownloadError("THE EXPORT HAS NOT FINISHED YET.");
      } else {
        setDownloadError(
          queryErrorMessage(error, "THE EXPORT DOWNLOAD FAILED."),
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
        [!]{" "}
        {queryErrorMessage(
          statusQuery.error,
          "THE EXPORT STATUS COULD NOT BE LOADED.",
        )}
      </div>
    );
  }
  if (!status) {
    return (
      <div className="loading-line" role="status" data-testid="qw-export-status">
        EXPORT QUEUED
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
        [!] EXPORT FAILED{status.error ? ` — ${status.error}` : "."}
      </div>
    );
  }
  if (status.status === "SUCCEEDED") {
    return (
      <div className="bulk-bar" data-testid="qw-export-status">
        <span>
          EXPORT READY (AS AT EXPORT TIME)
          {status.rows !== null ? ` · ${status.rows} ROWS` : ""}
          {status.expires_at ? ` · EXPIRES ${status.expires_at.slice(0, 10)}` : ""}
        </span>
        <span className="filter-actions">
          {downloadError ? (
            <span role="alert" data-testid="qw-download-error">
              [!] {downloadError}
            </span>
          ) : null}
          <Button
            size="sm"
            disabled={downloading}
            onClick={() => void onDownload()}
            data-testid="qw-export-download"
          >
            {downloading ? "[ DOWNLOADING ... ]" : "[ DOWNLOAD ]"}
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div className="loading-line" role="status" data-testid="qw-export-status">
      EXPORT {status.status ?? "QUEUED"}
      {status.progress !== null && status.progress !== undefined
        ? ` · ${status.progress}%`
        : ""}
    </div>
  );
}

type BaseQuery =
  | { mode: "RAW"; sql: string }
  | { mode: "BUILDER"; definition: BuilderDefinition };

/**
 * Query report writer workspace (feature 22): visual single-view builder or
 * raw SELECT/WITH mode, bound parameter panel, results grid with truncation
 * notice, save/share controls, CSV export reusing the feature-21 job and
 * audited run history. Read-only by construction — there is no write path.
 */
export function QueryWriterPage({
  canRun,
  canSave,
  canManage,
  userId,
}: QueryWriterPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const saveTitleId = useId();
  const historyTitleId = useId();

  const schemaQuery = useQuery(querySchemaQueryOptions());
  const savedQueriesQuery = useQuery(savedQueriesQueryOptions());
  const runsQuery = useQuery(queryRunsQueryOptions());

  const schema: QuerySchemaOut | undefined = schemaQuery.data;
  const views = schema?.views ?? [];
  const limits = schema?.limits ?? FALLBACK_LIMITS;
  const configured = schema?.configured ?? false;

  const [mode, setMode] = useState<QueryMode>("BUILDER");
  const [builder, setBuilder] = useState<BuilderState>(emptyBuilderState(""));
  const [rawSql, setRawSql] = useState("");
  const [rawParams, setRawParams] = useState<Record<string, string>>({});
  const [rowLimit, setRowLimit] = useState("");
  const [loadedSaved, setLoadedSaved] = useState<SavedQueryOut | null>(null);
  const [lastRun, setLastRun] = useState<{
    payload: QueryRunCreate;
    result: QueryRunOut;
  } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveDescription, setSaveDescription] = useState("");
  const [saveShared, setSaveShared] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<SavedQueryOut | null>(null);
  const [historyDetail, setHistoryDetail] = useState<QueryRunHistoryOut | null>(
    null,
  );
  const [exportId, setExportId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const effectiveBuilder: BuilderState = builder.view
    ? builder
    : emptyBuilderState(views[0]?.name ?? "");
  const placeholders = extractPlaceholders(rawSql);

  const invalidateSaved = () => {
    void queryClient.invalidateQueries({ queryKey: queryWriterKeys.saved() });
  };
  const invalidateRuns = () => {
    void queryClient.invalidateQueries({ queryKey: queryWriterKeys.runs() });
  };

  const buildBaseQuery = (): BaseQuery | string => {
    if (mode === "RAW") {
      if (!rawSql.trim()) {
        return "ENTER A SELECT OR WITH STATEMENT.";
      }
      return { mode: "RAW", sql: rawSql };
    }
    const issue = validateBuilderState(effectiveBuilder);
    if (issue) {
      return issue;
    }
    return {
      mode: "BUILDER",
      definition: toBuilderDefinition(effectiveBuilder, null),
    };
  };

  const parseLimit = (): number | null | string => {
    if (!rowLimit.trim()) {
      return null;
    }
    const value = Number(rowLimit);
    if (!Number.isInteger(value) || value < 1) {
      return "ROW LIMIT MUST BE A WHOLE NUMBER OF AT LEAST 1.";
    }
    if (value > limits.max_limit) {
      return `ROW LIMIT MUST NOT EXCEED ${limits.max_limit}.`;
    }
    return value;
  };

  const runMutation = useMutation({
    mutationFn: (payload: QueryRunCreate) => runQuery(payload),
    onSuccess: (result, payload) => {
      setRunError(null);
      setLastRun({ payload, result });
      invalidateRuns();
    },
    onError: (error) => {
      setRunError(queryErrorMessage(error, "THE QUERY COULD NOT BE RUN."));
      setLastRun(null);
      invalidateRuns();
    },
  });

  const handleRun = () => {
    if (!canRun) {
      return;
    }
    if (!configured) {
      setRunError("THE QUERY WRITER IS NOT CONFIGURED.");
      return;
    }
    const base = buildBaseQuery();
    if (typeof base === "string") {
      setRunError(base);
      return;
    }
    const limit = parseLimit();
    if (typeof limit === "string") {
      setRunError(limit);
      return;
    }
    let payload: QueryRunCreate;
    if (base.mode === "RAW") {
      const params: Record<string, unknown> = {};
      for (const name of placeholders) {
        const value = rawParams[name] ?? "";
        if (value.trim() === "") {
          setRunError(`PROVIDE A VALUE FOR :${name}.`);
          return;
        }
        params[name] = value;
      }
      payload = {
        mode: "RAW",
        sql: base.sql,
        params,
        limit,
        saved_query_id: loadedSaved?.mode === "RAW" ? loadedSaved.id : null,
      };
    } else {
      payload = {
        mode: "BUILDER",
        definition: toBuilderDefinition(effectiveBuilder, limit),
        saved_query_id: loadedSaved?.mode === "BUILDER" ? loadedSaved.id : null,
      };
    }
    setRunError(null);
    runMutation.mutate(payload);
  };

  const exportMutation = useMutation({
    mutationFn: (input: QueryExportCreate) => createQueryExport(input),
    onSuccess: (created) => {
      setExportError(null);
      setExportId(created.export_id);
      showToast("EXPORT QUEUED IN THE BACKGROUND.");
    },
    onError: (error) =>
      setExportError(queryErrorMessage(error, "THE EXPORT COULD NOT BE STARTED.")),
  });

  const handleExport = () => {
    if (!lastRun || !canRun || !configured) {
      return;
    }
    const payload = lastRun.payload;
    const input: QueryExportCreate =
      payload.mode === "RAW"
        ? { mode: "RAW", sql: payload.sql ?? "", params: payload.params ?? {} }
        : { mode: "BUILDER", definition: payload.definition ?? null };
    setExportId(null);
    setExportError(null);
    exportMutation.mutate(input);
  };

  const saveMutation = useMutation({
    mutationFn: (input: { base: BaseQuery; name: string; description: string; shared: boolean }) => {
      const description = input.description === "" ? null : input.description;
      if (
        loadedSaved &&
        loadedSaved.mode === input.base.mode &&
        loadedSaved.owner_user_id === userId
      ) {
        const update: SavedQueryUpdate = { name: input.name, description };
        if (input.base.mode === "RAW") {
          update.sql_text = input.base.sql;
        } else {
          update.definition = input.base.definition;
        }
        if (canManage) {
          update.shared = input.shared;
        }
        return updateSavedQuery(loadedSaved.id, update);
      }
      const create: SavedQueryCreate = {
        name: input.name,
        description,
        mode: input.base.mode,
        shared: canManage && input.shared,
      };
      if (input.base.mode === "RAW") {
        create.sql_text = input.base.sql;
      } else {
        create.definition = input.base.definition;
      }
      return createSavedQuery(create);
    },
    onSuccess: (saved) => {
      setLoadedSaved(saved);
      setSaveOpen(false);
      showToast("QUERY SAVED.");
      invalidateSaved();
    },
    onError: (error) =>
      setSaveError(queryErrorMessage(error, "THE QUERY COULD NOT BE SAVED.")),
  });

  const openSave = () => {
    setSaveName(loadedSaved?.name ?? "");
    setSaveDescription(loadedSaved?.description ?? "");
    setSaveShared(loadedSaved?.shared ?? false);
    setSaveError(null);
    setSaveOpen(true);
  };

  const submitSave = () => {
    const name = saveName.trim();
    if (!name) {
      setSaveError("NAME IS REQUIRED.");
      return;
    }
    const base = buildBaseQuery();
    if (typeof base === "string") {
      setSaveError(base);
      return;
    }
    setSaveError(null);
    saveMutation.mutate({
      base,
      name,
      description: saveDescription.trim(),
      shared: saveShared,
    });
  };

  const shareMutation = useMutation({
    mutationFn: (input: { id: string; shared: boolean }) =>
      shareSavedQuery(input.id, input.shared),
    onSuccess: (saved) => {
      if (loadedSaved?.id === saved.id) {
        setLoadedSaved(saved);
      }
      showToast(saved.shared ? "QUERY SHARED." : "QUERY NO LONGER SHARED.");
      invalidateSaved();
    },
    onError: (error) =>
      showToast(queryErrorMessage(error, "THE SHARE SETTING COULD NOT BE CHANGED.")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteSavedQuery(id),
    onSuccess: (_result, id) => {
      if (loadedSaved?.id === id) {
        setLoadedSaved(null);
      }
      setDeleteTarget(null);
      showToast("QUERY DELETED.");
      invalidateSaved();
    },
    onError: (error) => {
      setDeleteTarget(null);
      showToast(queryErrorMessage(error, "THE QUERY COULD NOT BE DELETED."));
    },
  });

  const loadSaved = (saved: SavedQueryOut) => {
    setLoadedSaved(saved);
    setMode(saved.mode);
    setRunError(null);
    if (saved.mode === "RAW") {
      setRawSql(saved.sql_text ?? "");
      setRawParams({});
    } else {
      setBuilder(
        fromBuilderDefinition(saved.definition, views, views[0]?.name ?? ""),
      );
    }
    showToast(`LOADED ${saved.name.toUpperCase()}.`);
  };

  const savedQueries = savedQueriesQuery.data ?? [];
  const runs = runsQuery.data ?? [];

  const savedColumns: DataTableColumn<SavedQueryOut>[] = [
    {
      key: "name",
      header: "NAME",
      render: (row) => (
        <span>
          {row.name}
          <span className="cell-sub">
            {row.owner_user_id === userId ? "YOURS" : "SHARED BY ANOTHER USER"}
            {row.description ? ` · ${row.description}` : ""}
          </span>
        </span>
      ),
    },
    {
      key: "mode",
      header: "MODE",
      render: (row) => row.mode,
    },
    {
      key: "shared",
      header: "VISIBILITY",
      render: (row) => (
        <StatusPill tone={row.shared ? "default" : "muted"}>
          {row.shared ? "SHARED" : "PRIVATE"}
        </StatusPill>
      ),
    },
    {
      key: "updated",
      header: "UPDATED",
      render: (row) => formatTimestamp(row.updated_at),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => {
        const isOwner = row.owner_user_id === userId;
        if (!canManage && !(isOwner && canSave)) {
          return <span className="cell-sub">CLICK ROW TO LOAD</span>;
        }
        return (
          <span className="row-actions">
            {canManage ? (
              <button
                type="button"
                className="row-action"
                data-testid={`qw-saved-share-${row.id}`}
                disabled={shareMutation.isPending}
                onClick={() =>
                  shareMutation.mutate({ id: row.id, shared: !row.shared })
                }
              >
                {row.shared ? "[ UNSHARE ]" : "[ SHARE ]"}
              </button>
            ) : null}
            {isOwner && canSave ? (
              <button
                type="button"
                className="row-action"
                data-testid={`qw-saved-delete-${row.id}`}
                onClick={() => setDeleteTarget(row)}
              >
                [ DELETE ]
              </button>
            ) : null}
          </span>
        );
      },
    },
  ];

  const runColumns: DataTableColumn<QueryRunHistoryOut>[] = [
    {
      key: "when",
      header: "WHEN",
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "mode",
      header: "MODE",
      render: (row) => row.mode,
    },
    {
      key: "outcome",
      header: "OUTCOME",
      render: (row) => (
        <StatusPill tone={outcomeTone(row.outcome)}>{row.outcome}</StatusPill>
      ),
    },
    {
      key: "rows",
      header: "ROWS",
      numeric: true,
      render: (row) => `${row.row_count}${row.truncated ? "+" : ""}`,
    },
    {
      key: "duration",
      header: "MS",
      numeric: true,
      render: (row) => String(row.duration_ms),
    },
    {
      key: "statement",
      header: "STATEMENT",
      render: (row) => (
        <span
          className="qw-statement-cell"
          title={row.statement_text}
          data-testid={`qw-run-statement-${row.id}`}
        >
          {row.statement_text.replace(/\s+/g, " ").slice(0, 70)}
        </span>
      ),
    },
  ];

  const updatingLoaded =
    loadedSaved !== null &&
    loadedSaved.mode === mode &&
    loadedSaved.owner_user_id === userId;

  return (
    <>
      <PageHeader
        title="QUERY WRITER"
        subtitle="AD-HOC REPORTS OVER PRE-JOINED REPORTING CUBES · READ-ONLY"
        breadcrumbs={[{ label: "QUERY WRITER" }]}
        actions={
          <>
            {canSave ? (
              <Button data-testid="qw-save-button" onClick={openSave}>
                {updatingLoaded ? "[ UPDATE QUERY ]" : "[ SAVE QUERY ]"}
              </Button>
            ) : null}
            {canRun ? (
              <Button
                variant="primary"
                data-testid="qw-run-button"
                disabled={
                  runMutation.isPending || schemaQuery.isLoading || !configured
                }
                onClick={handleRun}
              >
                {runMutation.isPending ? "[ RUNNING ... ]" : "[ RUN ]"}
              </Button>
            ) : null}
          </>
        }
      />

      {schemaQuery.isError ? (
        <div className="error-state" role="alert" data-testid="qw-schema-error">
          [!]{" "}
          {queryErrorMessage(
            schemaQuery.error,
            "THE REPORTING CUBE SCHEMA COULD NOT BE LOADED.",
          )}
        </div>
      ) : null}
      {!schemaQuery.isLoading && schemaQuery.data && !configured ? (
        <div
          className="error-state"
          role="alert"
          data-testid="qw-not-configured"
        >
          [!] THE QUERY WRITER IS NOT CONFIGURED — THE READ-ONLY REPORTING
          DATABASE LOGIN IS MISSING. THE REST OF THE SYSTEM IS UNAFFECTED.
        </div>
      ) : null}
      {!canRun ? (
        <div className="bulk-bar" data-testid="qw-readonly-banner">
          <span>
            READ ONLY · reports:query:run REQUIRED TO RUN QUERIES
          </span>
        </div>
      ) : null}

      <div className="editor-layout">
        <div className="qw-main">
          <Panel aria-labelledby="qw-query-title">
            <PanelHead
              title="QUERY"
              id="qw-query-title"
              meta={mode === "BUILDER" ? "BUILDER · ONE CUBE" : "RAW · ONE STATEMENT"}
              actions={
                <SegmentedControl
                  label="Query mode"
                  options={[
                    { value: "BUILDER", label: "BUILDER" },
                    { value: "RAW", label: "RAW SQL" },
                  ]}
                  value={mode}
                  onChange={(value) => setMode(value as QueryMode)}
                />
              }
            />
            <PanelBody>
              {loadedSaved ? (
                <div className="bulk-bar" data-testid="qw-loaded-query">
                  <span>
                    LOADED SAVED QUERY · <strong>{loadedSaved.name}</strong>
                    {loadedSaved.owner_user_id === userId ? "" : " · SHARED"}
                  </span>
                  <span className="bulk-actions">
                    <Button
                      size="sm"
                      variant="text"
                      data-testid="qw-clear-loaded"
                      onClick={() => setLoadedSaved(null)}
                    >
                      [ NEW QUERY ]
                    </Button>
                  </span>
                </div>
              ) : null}
              {schemaQuery.isLoading ? (
                <div className="loading-line" role="status">
                  LOADING REPORTING CUBE SCHEMA
                </div>
              ) : mode === "BUILDER" ? (
                <BuilderPanel
                  views={views}
                  value={effectiveBuilder}
                  onChange={setBuilder}
                />
              ) : (
                <>
                  <SqlEditor
                    value={rawSql}
                    onChange={setRawSql}
                    ariaLabel="Raw SQL query"
                  />
                  {placeholders.length > 0 ? (
                    <div
                      className="form-grid qw-params"
                      data-testid="qw-params-panel"
                    >
                      {placeholders.map((name) => (
                        <Field
                          key={name}
                          label={`:${name}`}
                          htmlFor={`qw-param-${name}`}
                          hint="BOUND PARAMETER VALUE"
                        >
                          <Input
                            id={`qw-param-${name}`}
                            data-testid={`qw-param-${name}`}
                            value={rawParams[name] ?? ""}
                            onChange={(event) =>
                              setRawParams((previous) => ({
                                ...previous,
                                [name]: event.target.value,
                              }))
                            }
                          />
                        </Field>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
              <div className="form-grid qw-limit-row">
                <Field
                  label="ROW LIMIT"
                  htmlFor="qw-row-limit"
                  hint={`OPTIONAL · DEFAULT ${limits.default_limit} · MAX ${limits.max_limit} · TIMEOUT ${Math.round(limits.timeout_ms / 1000)}S`}
                >
                  <Input
                    id="qw-row-limit"
                    data-testid="qw-row-limit"
                    inputMode="numeric"
                    placeholder={String(limits.default_limit)}
                    value={rowLimit}
                    onChange={(event) => setRowLimit(event.target.value)}
                  />
                </Field>
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="qw-results-title">
            <PanelHead
              title="RESULTS"
              id="qw-results-title"
              meta={
                lastRun
                  ? `${lastRun.result.row_count} ROWS · ${lastRun.result.duration_ms} MS`
                  : "NO RUN YET"
              }
              actions={
                lastRun && canRun ? (
                  <Button
                    size="sm"
                    data-testid="qw-export-button"
                    disabled={!configured || exportMutation.isPending}
                    onClick={handleExport}
                  >
                    {exportMutation.isPending
                      ? "[ EXPORTING ... ]"
                      : "[ EXPORT CSV ]"}
                  </Button>
                ) : undefined
              }
            />
            <PanelBody>
              {exportError ? (
                <div
                  className="error-state"
                  role="alert"
                  data-testid="qw-export-error"
                >
                  [!] {exportError}
                </div>
              ) : null}
              {exportId ? <QueryExportStatus exportId={exportId} /> : null}
              {runError ? (
                <div
                  className="error-state"
                  role="alert"
                  data-testid="qw-run-error"
                >
                  [!] {runError}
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
                        [!] TRUNCATED — ONLY THE FIRST{" "}
                        {lastRun.result.row_count} ROWS ARE SHOWN (ROW CAP HIT)
                      </span>
                      <span>
                        NARROW THE QUERY OR EXPORT CSV FOR THE FULL RESULT.
                      </span>
                    </div>
                  ) : null}
                  <ResultsGrid
                    key={lastRun.result.run_id}
                    result={lastRun.result}
                  />
                </>
              ) : (
                <div className="empty-state" data-testid="qw-no-results">
                  <strong>NO RESULTS YET</strong>
                  BUILD OR WRITE A QUERY, THEN RUN IT.
                </div>
              )}
            </PanelBody>
          </Panel>
        </div>

        <aside className="rail" aria-label="Reporting cubes">
          <Panel aria-labelledby="qw-schema-title">
            <PanelHead
              title="REPORTING CUBES"
              id="qw-schema-title"
              meta={`${views.length} CUBES · READ ONLY`}
            />
            <PanelBody>
              {views.length === 0 && !schemaQuery.isLoading ? (
                <span className="cell-sub">NO REPORTING CUBES AVAILABLE.</span>
              ) : null}
              {views.map((view, index) => {
                const cube = viewCubeFor(view.name);
                const businessColumns = view.columns.filter(
                  (column) => !column.is_key,
                );
                const idColumns = view.columns.filter(
                  (column) => column.is_key,
                );
                return (
                  <details
                    className="qw-schema-view"
                    key={view.name}
                    open={index === 0}
                    data-testid={`qw-schema-view-${view.name}`}
                  >
                    <summary>
                      <span className="qw-schema-title">{cube.title}</span>
                      <span className="cell-sub">{cube.grain}</span>
                    </summary>
                    <div className="qw-schema-meta">
                      <span className="qw-schema-raw">{view.name}</span>
                      <span className="qw-schema-desc">{cube.description}</span>
                    </div>
                    <ul className="qw-schema-cols">
                      {businessColumns.map((column) => (
                        <li key={column.name}>
                          <span>{column.name}</span>
                          <span className="qw-col-type">
                            {column.category}
                            {column.category === "jsonb"
                              ? " · NOT IN BUILDER"
                              : ""}
                          </span>
                        </li>
                      ))}
                      {idColumns.length > 0 ? (
                        <li
                          className="qw-schema-group"
                          data-testid={`qw-schema-id-group-${view.name}`}
                        >
                          ID COLUMNS · RAW JOIN ONLY
                        </li>
                      ) : null}
                      {idColumns.map((column) => (
                        <li key={column.name}>
                          <span>{column.name}</span>
                          <span className="qw-col-type">
                            {column.category} · ID
                            {column.category === "jsonb"
                              ? " · NOT IN BUILDER"
                              : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                );
              })}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <Panel aria-labelledby="qw-saved-title">
        <PanelHead
          title="SAVED QUERIES"
          id="qw-saved-title"
          meta={`${savedQueries.length} SAVED · CLICK TO LOAD`}
        />
        <DataTable
          columns={savedColumns}
          rows={savedQueries}
          getRowKey={(row) => row.id}
          onRowClick={loadSaved}
          caption="Saved queries visible to you: your own plus queries shared by others. Click a row to load it."
          emptyTitle="NO SAVED QUERIES"
          emptyMessage="SAVE A QUERY TO REUSE IT LATER. SAVED QUERIES ARE PRIVATE UNTIL SHARED."
        />
        {savedQueriesQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {queryErrorMessage(
                savedQueriesQuery.error,
                "SAVED QUERIES COULD NOT BE LOADED.",
              )}
            </div>
          </PanelBody>
        ) : null}
      </Panel>

      <Panel aria-labelledby="qw-history-title">
        <PanelHead
          title="RUN HISTORY"
          id="qw-history-title"
          meta={`${runs.length} RUNS · CLICK FOR DETAIL`}
        />
        <DataTable
          columns={runColumns}
          rows={runs}
          getRowKey={(row) => row.id}
          onRowClick={setHistoryDetail}
          caption="Audited query run history: actor scope applies (your runs, or every run with reports:query:manage)."
          emptyTitle="NO RUNS YET"
          emptyMessage="EVERY RUN — INCLUDING BLOCKED AND TIMED-OUT ONES — IS RECORDED HERE."
        />
        <div className="panel-body">
          <span className="cell-sub">
            CLICK A ROW FOR THE FULL STATEMENT AND PARAMETERS · EVERY RUN IS
            AUDITED · RESULT ROWS ARE NEVER STORED.
          </span>
        </div>
        {runsQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {queryErrorMessage(
                runsQuery.error,
                "RUN HISTORY COULD NOT BE LOADED.",
              )}
            </div>
          </PanelBody>
        ) : null}
      </Panel>

      <Dialog
        open={saveOpen}
        onClose={() => {
          if (!saveMutation.isPending) {
            setSaveOpen(false);
          }
        }}
        aria-labelledby={saveTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">
              {mode === "BUILDER" ? "SAVED BUILDER QUERY" : "SAVED RAW QUERY"}
            </span>
            <h2 id={saveTitleId} className="dialog-title">
              {updatingLoaded ? "UPDATE SAVED QUERY" : "SAVE QUERY"}
            </h2>
          </div>
          <IconButton
            label="Close save dialog"
            size="sm"
            onClick={() => {
              if (!saveMutation.isPending) {
                setSaveOpen(false);
              }
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {saveError ? (
            <div
              className="error-state"
              role="alert"
              data-testid="qw-save-error"
            >
              [!] {saveError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="qw-save-name">NAME *</label>
            <Input
              id="qw-save-name"
              data-testid="qw-save-name"
              value={saveName}
              disabled={saveMutation.isPending}
              onChange={(event) => setSaveName(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="qw-save-description">DESCRIPTION</label>
            <Textarea
              id="qw-save-description"
              data-testid="qw-save-description"
              value={saveDescription}
              disabled={saveMutation.isPending}
              onChange={(event) => setSaveDescription(event.target.value)}
            />
          </div>
          {canManage ? (
            <div className="field">
              <label htmlFor="qw-save-shared">SHARE WITH OTHER REPORTERS</label>
              <label className="check-control" htmlFor="qw-save-shared">
                <input
                  id="qw-save-shared"
                  data-testid="qw-save-shared"
                  type="checkbox"
                  checked={saveShared}
                  disabled={saveMutation.isPending}
                  onChange={(event) => setSaveShared(event.target.checked)}
                />
                <span>{saveShared ? "SHARED" : "PRIVATE"}</span>
              </label>
            </div>
          ) : (
            <p className="field-hint">
              SAVED QUERIES ARE PRIVATE. SHARING REQUIRES reports:query:manage.
            </p>
          )}
          {updatingLoaded ? (
            <p className="field-hint">
              SAVING UPDATES THE LOADED QUERY “{loadedSaved?.name}”.
            </p>
          ) : (
            <p className="field-hint">SAVING CREATES A NEW SAVED QUERY.</p>
          )}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setSaveOpen(false)}
            disabled={saveMutation.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            data-testid="qw-save-submit"
            disabled={saveMutation.isPending}
            onClick={submitSave}
          >
            {saveMutation.isPending ? "[ SAVING ... ]" : "[ SAVE QUERY ]"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="DELETE SAVED QUERY"
        description={
          deleteTarget
            ? `DELETE “${deleteTarget.name}”. RUN HISTORY STAYS; THIS CANNOT BE UNDONE.`
            : ""
        }
        confirmLabel="[ DELETE ]"
        busyLabel="[ DELETING ... ]"
        busy={deleteMutation.isPending}
        onConfirm={() => {
          if (deleteTarget) {
            deleteMutation.mutate(deleteTarget.id);
          }
        }}
        onClose={() => {
          if (!deleteMutation.isPending) {
            setDeleteTarget(null);
          }
        }}
      />

      <Dialog
        open={historyDetail !== null}
        onClose={() => setHistoryDetail(null)}
        aria-labelledby={historyTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">RUN HISTORY</span>
            <h2 id={historyTitleId} className="dialog-title">
              {historyDetail?.outcome ?? "RUN"}{" "}
              {historyDetail?.mode ? `· ${historyDetail.mode}` : ""}
            </h2>
          </div>
          <IconButton
            label="Close run detail"
            size="sm"
            onClick={() => setHistoryDetail(null)}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        {historyDetail ? (
          <div className="dialog-body">
            <p className="field-hint">
              {formatTimestamp(historyDetail.created_at)} ·{" "}
              {historyDetail.row_count}
              {historyDetail.truncated ? "+" : ""} ROWS ·{" "}
              {historyDetail.duration_ms} MS
            </p>
            {historyDetail.error_code ? (
              <div className="error-state" role="alert">
                [!] {historyDetail.error_code}
                {historyDetail.error_message
                  ? ` — ${historyDetail.error_message}`
                  : ""}
              </div>
            ) : null}
            <pre className="qw-statement" data-testid="qw-history-statement">
              {historyDetail.statement_text}
            </pre>
            <pre className="qw-statement" data-testid="qw-history-params">
              {JSON.stringify(historyDetail.params, null, 2)}
            </pre>
          </div>
        ) : null}
        <div className="dialog-foot">
          <Button onClick={() => setHistoryDetail(null)}>[ CLOSE ]</Button>
        </div>
      </Dialog>
    </>
  );
}
