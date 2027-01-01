import { useEffect, useId, useMemo, useRef, useState } from "react";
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
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { t, tx } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import {
  viewCubeFor,
  createSavedQuery,
  deleteSavedQuery,
  queryErrorMessage,
  shareSavedQuery,
  updateSavedQuery,
  type BuilderDefinition,
  type QueryColumnOut,
  type QueryMode,
  type QueryRunCreate,
  type QueryRunHistoryOut,
  type QuerySchemaOut,
  type SavedQueryCreate,
  type SavedQueryOut,
  type SavedQueryUpdate,
} from "./api";
import {
  cleanSort,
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
import { QueryParameters } from "./query-parameters";
import { QueryResults } from "./query-results";
import { SqlEditor, type SqlEditorHandle } from "./sql-editor";
import { clearHandedOverQuery, readHandedOverQuery } from "./handover";
import { parseRowLimit, rawRunPayload, useQueryRun } from "./use-query-run";

export interface QueryWriterPageProps {
  canRun: boolean;
  canSave: boolean;
  canManage: boolean;
  userId: string;
}

const FALLBACK_LIMITS = { default_limit: 1000, max_limit: 5000, timeout_ms: 30000 };

/**
 * Starter SQL over approved views only (issue 189). View and column names
 * verified in migration 20261231_0082 (reporting_stock_balances:
 * product_code, product_name, warehouse_code, location_code, available,
 * reorder_point; reporting_sales_invoice_lines: customer_code,
 * customer_name, net_amount; reporting_products: type_code, type_name),
 * docs/reporting-views.md and APPROVED_VIEWS in querywriter.py. Starters
 * only insert editable text; the server checker stays the authority.
 */
const STARTER_QUERIES = [
  {
    key: "stock-below-reorder-point",
    label: t("query-writer.starter-stock-below-reorder-point", "Stock below reorder point"),
    sql: [
      "SELECT product_code, product_name, warehouse_code, location_code, available, reorder_point",
      "FROM reporting_stock_balances", // not a label
      "WHERE reorder_point IS NOT NULL AND available < reorder_point", // not a label
      "ORDER BY product_code", // not a label
    ].join("\n"),
  },
  {
    key: "sales-by-customer",
    label: t("query-writer.starter-sales-by-customer", "Sales by customer"),
    sql: [
      "SELECT customer_code, customer_name, SUM(net_amount) AS total_net",
      "FROM reporting_sales_invoice_lines", // not a label
      "GROUP BY customer_code, customer_name", // not a label
      "ORDER BY total_net DESC", // not a label
    ].join("\n"),
  },
  {
    key: "products-by-type",
    label: t("query-writer.starter-products-by-type", "Products by type"),
    sql: [
      "SELECT type_code, type_name, COUNT(*) AS product_count",
      "FROM reporting_products", // not a label
      "GROUP BY type_code, type_name", // not a label
      "ORDER BY type_name", // not a label
    ].join("\n"),
  },
] as const;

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

  // A query sent here by the record inspector's Open in Query Writer.
  const [handedOver] = useState(readHandedOverQuery);
  useEffect(clearHandedOverQuery, []);

  const [mode, setMode] = useState<QueryMode>(handedOver ? "RAW" : "BUILDER");
  const [builder, setBuilder] = useState<BuilderState>(emptyBuilderState(""));
  const [rawSql, setRawSql] = useState(handedOver?.sql ?? "");
  const [rawParams, setRawParams] = useState<Record<string, string>>(
    handedOver?.params ?? {},
  );
  const [rowLimit, setRowLimit] = useState("");
  const [loadedSaved, setLoadedSaved] = useState<SavedQueryOut | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveDescription, setSaveDescription] = useState("");
  const [saveShared, setSaveShared] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<SavedQueryOut | null>(null);
  const [historyDetail, setHistoryDetail] = useState<QueryRunHistoryOut | null>(
    null,
  );
  const effectiveBuilder: BuilderState = builder.view
    ? builder
    : emptyBuilderState(views[0]?.name ?? "");
  const sqlEditorRef = useRef<SqlEditorHandle | null>(null);
  // Schema-aware Raw SQL suggestions, stable between renders (issue 189),
  // built the same way as the inspector popup.
  const completions = useMemo(
    () =>
      Object.fromEntries(
        (schema?.views ?? []).map((view) => [
          view.name,
          view.columns.map((column) => column.name),
        ]),
      ),
    [schema],
  );
  const queryRun = useQueryRun({
    onExportQueued: () => showToast(t("query-writer.export-queued-in-the-background", "Export queued in the background.")),
  });
  const { lastRun, setRunError } = queryRun;

  const invalidateSaved = () => {
    void queryClient.invalidateQueries({ queryKey: queryWriterKeys.saved() });
  };

  const selectBuilderCube = (viewName: string) => {
    if (viewName !== effectiveBuilder.view) {
      setBuilder(emptyBuilderState(viewName));
    }
  };

  const insertAtCursor = (text: string) => {
    sqlEditorRef.current?.insertText(text);
  };

  // Rail column clicks add a plain Builder field only where that stays a
  // valid plain-field report for the selected cube (issue 189, QRY-02):
  // business columns only, never grouped reports or totals reports.
  const canAddRailColumn = (viewName: string, column: QueryColumnOut) =>
    viewName === effectiveBuilder.view &&
    !column.is_key &&
    column.category !== "jsonb" &&
    effectiveBuilder.groupBy.length === 0 &&
    effectiveBuilder.aggregates.length === 0 &&
    !effectiveBuilder.fields.includes(column.name);

  const addRailField = (name: string) => {
    setBuilder(
      cleanSort({
        ...effectiveBuilder,
        fields: [...effectiveBuilder.fields, name],
      }),
    );
  };

  const buildBaseQuery = (): BaseQuery | string => {
    if (mode === "RAW") {
      if (!rawSql.trim()) {
        return t("query-writer.enter-a-select-or-with-statement", "Enter a SELECT or WITH statement.");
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

  const handleRun = () => {
    if (!canRun) {
      return;
    }
    if (!configured) {
      setRunError(t("query-writer.the-query-writer-is-not-configured", "The Query Writer is not configured."));
      return;
    }
    const base = buildBaseQuery();
    if (typeof base === "string") {
      setRunError(base);
      return;
    }
    const limit = parseRowLimit(rowLimit, limits.max_limit);
    if (typeof limit === "string") {
      setRunError(limit);
      return;
    }
    const savedQueryId = loadedSaved?.mode === base.mode ? loadedSaved.id : null;
    const payload: QueryRunCreate | string =
      base.mode === "RAW"
        ? rawRunPayload(base.sql, rawParams, limit, savedQueryId)
        : {
            mode: "BUILDER",
            definition: toBuilderDefinition(effectiveBuilder, limit),
            saved_query_id: savedQueryId,
          };
    if (typeof payload === "string") {
      setRunError(payload);
      return;
    }
    queryRun.run(payload);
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
      showToast(t("query-writer.query-saved", "Query saved."));
      invalidateSaved();
    },
    onError: (error) =>
      setSaveError(queryErrorMessage(error, t("query-writer.the-query-could-not-be-saved", "The query could not be saved."))),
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
      setSaveError(t("common.name-is-required", "Name is required."));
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
      showToast(saved.shared ? t("query-writer.query-shared", "Query shared.") : t("query-writer.query-no-longer-shared", "Query no longer shared."));
      invalidateSaved();
    },
    onError: (error) =>
      showToast(queryErrorMessage(error, t(
        "query-writer.the-share-setting-could-not-be-changed",
        "The share setting could not be changed.",
      ))),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteSavedQuery(id),
    onSuccess: (_result, id) => {
      if (loadedSaved?.id === id) {
        setLoadedSaved(null);
      }
      setDeleteTarget(null);
      showToast(t("query-writer.query-deleted", "Query deleted."));
      invalidateSaved();
    },
    onError: (error) => {
      setDeleteTarget(null);
      showToast(queryErrorMessage(error, t("query-writer.the-query-could-not-be-deleted", "The query could not be deleted.")));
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
    showToast(t("query-writer.loaded-saved", "Loaded {saved}.", { saved: saved.name }));
  };

  const savedQueries = savedQueriesQuery.data ?? [];
  const runs = runsQuery.data ?? [];

  const savedColumns: DataTableColumn<SavedQueryOut>[] = [
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => (
        <span>
          {row.name}
          <span className="cell-sub">
            {row.owner_user_id === userId ? t("query-writer.yours", "Yours") : t("query-writer.shared-by-another-user", "Shared by another user")}
            {row.description ? ` · ${row.description}` : ""}
          </span>
        </span>
      ),
    },
    {
      key: "mode",
      header: t("query-writer.mode", "Mode"),
      render: (row) => sentenceCase(row.mode),
    },
    {
      key: "shared",
      header: t("query-writer.visibility", "Visibility"),
      render: (row) => (
        <StatusPill tone={row.shared ? "default" : "muted"}>
          {row.shared ? t("query-writer.shared", "Shared") : t("query-writer.private", "Private")}
        </StatusPill>
      ),
    },
    {
      key: "updated",
      header: t("common.updated", "Updated"),
      render: (row) => formatTimestamp(row.updated_at),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => {
        const isOwner = row.owner_user_id === userId;
        if (!canManage && !(isOwner && canSave)) {
          return <span className="cell-sub">{t("query-writer.click-row-to-load", "Click row to load")}</span>;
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
                {row.shared ? t("query-writer.action-unshare", "Unshare") : t("query-writer.action-share", "Share")}
              </button>
            ) : null}
            {isOwner && canSave ? (
              <button
                type="button"
                className="row-action"
                data-testid={`qw-saved-delete-${row.id}`}
                onClick={() => setDeleteTarget(row)}
              >
                {t("common.action-delete", "Delete")}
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
      header: t("query-writer.when", "When"),
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "mode",
      header: t("query-writer.mode", "Mode"),
      render: (row) => sentenceCase(row.mode),
    },
    {
      key: "outcome",
      header: t("query-writer.outcome", "Outcome"),
      render: (row) => (
        <StatusPill tone={outcomeTone(row.outcome)}>{row.outcome}</StatusPill>
      ),
    },
    {
      key: "rows",
      header: t("common.rows-2", "Rows"),
      numeric: true,
      render: (row) => `${row.row_count}${row.truncated ? "+" : ""}`,
    },
    {
      key: "duration",
      header: t("query-writer.time-ms", "Time, ms"),
      numeric: true,
      render: (row) => String(row.duration_ms),
    },
    {
      key: "statement",
      header: t("query-writer.statement", "Statement"),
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
        title={t("query-writer.query-writer", "Query Writer")}
        subtitle={t(
          "query-writer.ad-hoc-reports-over-pre-joined-reporting",
          "Ad-hoc reports over pre-joined reporting cubes · Read-only",
        )}
        breadcrumbs={[{ label: t("query-writer.query-writer", "Query Writer") }]}
        actions={
          <>
            {canSave ? (
              <Button data-testid="qw-save-button" onClick={openSave}>
                {updatingLoaded ? t("query-writer.update-query", "Update query") : t("query-writer.save-query", "Save query")}
              </Button>
            ) : null}
            {canRun ? (
              <Button
                variant="primary"
                data-testid="qw-run-button"
                disabled={
                  queryRun.running || schemaQuery.isLoading || !configured
                }
                onClick={handleRun}
              >
                {queryRun.running ? t("query-writer.action-running", "Running…") : t("query-writer.action-run", "Run")}
              </Button>
            ) : null}
          </>
        }
      />

      {schemaQuery.isError ? (
        <div className="error-state" role="alert" data-testid="qw-schema-error">
          {queryErrorMessage(
            schemaQuery.error,
            t(
              "query-writer.the-reporting-cube-schema-could-not-be",
              "The reporting cube schema could not be loaded.",
            ),
          )}
        </div>
      ) : null}
      {!schemaQuery.isLoading && schemaQuery.data && !configured ? (
        <div
          className="error-state"
          role="alert"
          data-testid="qw-not-configured"
        >
          {t(
            "query-writer.the-query-writer-is-not-configured-the",
            "The Query Writer is not configured — the read-only reporting database login is missing. The rest of the system is unaffected.",
          )}
        </div>
      ) : null}
      {!canRun ? (
        <div className="bulk-bar" data-testid="qw-readonly-banner">
          <span>
            {t(
              "query-writer.read-only-reports-query-run-required-to",
              "Read only · reports:query:run required to run queries",
            )}
          </span>
        </div>
      ) : null}

      <div className="editor-layout">
        <div className="qw-main">
          <Panel aria-labelledby="qw-query-title">
            <PanelHead
              title={t("query-writer.query", "Query")}
              id="qw-query-title"
              meta={mode === "BUILDER" ? t("query-writer.builder-one-cube", "Builder · One cube") : t("query-writer.raw-one-statement", "Raw · One statement")}
              actions={
                <SegmentedControl
                  label={t("query-writer.query-mode", "Query mode")}
                  options={[
                    { value: "BUILDER", label: t("query-writer.builder", "Builder") },
                    { value: "RAW", label: t("query-writer.raw-sql", "Raw SQL") },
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
                    {loadedSaved.owner_user_id === userId ? tx(
                      "query-writer.loaded-saved-query-loaded-saved",
                      "Loaded saved query · {loadedSaved}",
                      { loadedSaved: <strong>{loadedSaved.name}</strong> },
                    ) : tx(
                      "query-writer.loaded-saved-query-loaded-saved-shared",
                      "Loaded saved query · {loadedSaved} · Shared",
                      { loadedSaved: <strong>{loadedSaved.name}</strong> },
                    )}
                  </span>
                  <span className="bulk-actions">
                    <Button
                      size="sm"
                      variant="text"
                      data-testid="qw-clear-loaded"
                      onClick={() => setLoadedSaved(null)}
                    >
                      {t("query-writer.new-query", "New query")}
                    </Button>
                  </span>
                </div>
              ) : null}
              {schemaQuery.isLoading ? (
                <div className="loading-line" role="status">
                  {t("query-writer.loading-reporting-cube-schema", "Loading reporting cube schema")}
                </div>
              ) : mode === "BUILDER" ? (
                <BuilderPanel
                  key={loadedSaved?.id ?? "new"}
                  views={views}
                  value={effectiveBuilder}
                  onChange={setBuilder}
                  rowLimit={rowLimit}
                  onRowLimitChange={setRowLimit}
                  limits={limits}
                />
              ) : (
                <>
                  <div className="qw-control-row" data-testid="qw-starters">
                    <span className="field-label">
                      {t("query-writer.starter-queries", "Starter queries")}
                    </span>
                    {STARTER_QUERIES.map((starter) => (
                      <Button
                        key={starter.key}
                        size="sm"
                        data-testid={`qw-starter-${starter.key}`}
                        onClick={() => setRawSql(starter.sql)}
                      >
                        {starter.label}
                      </Button>
                    ))}
                  </div>
                  <p className="field-hint">
                    {t(
                      "query-writer.starters-replace-the-sql",
                      "Starters replace the SQL in the editor. Edit them freely. The server checks every run before it executes.",
                    )}
                  </p>
                  <SqlEditor
                    ref={sqlEditorRef}
                    value={rawSql}
                    onChange={setRawSql}
                    ariaLabel={t("query-writer.raw-sql-query", "Raw SQL query")}
                    completions={completions}
                  />
                  <p className="field-hint" data-testid="qw-params-help">
                    {t(
                      "query-writer.bound-parameters-help",
                      "Values in boxes such as :code are sent separately and safely bound to the query. They are never pasted into the SQL text.",
                    )}
                  </p>
                  <QueryParameters
                    sql={rawSql}
                    values={rawParams}
                    onChange={setRawParams}
                  />
                </>
              )}
              {mode === "RAW" ? (
              <div className="form-grid qw-limit-row">
                <Field
                  label={t("query-writer.row-limit", "Row limit")}
                  htmlFor="qw-row-limit"
                  hint={t(
                    "query-writer.optional-default-default-limit-max-max-limit-timeout-timeout",
                    "Optional · Default {defaultLimit} · Max {maxLimit} · Timeout {timeoutMs} s",
                    { defaultLimit: limits.default_limit, maxLimit: limits.max_limit, timeoutMs: Math.round(limits.timeout_ms / 1000) },
                  )}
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
              ) : null}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="qw-results-title">
            <PanelHead
              title={t("query-writer.results", "Results")}
              id="qw-results-title"
              meta={
                lastRun
                  ? t(
                    "query-writer.row-count-rows-duration-ms-ms",
                    "{rowCount} rows · {durationMs} ms",
                    { rowCount: lastRun.result.row_count, durationMs: lastRun.result.duration_ms },
                  )
                  : t("query-writer.no-run-yet", "No run yet")
              }
              actions={
                lastRun && canRun ? (
                  <Button
                    size="sm"
                    data-testid="qw-export-button"
                    disabled={!configured || queryRun.exporting}
                    onClick={queryRun.exportLast}
                  >
                    {queryRun.exporting
                      ? t("common.action-exporting", "Exporting…")
                      : t("query-writer.export-to-csv", "Export to CSV")}
                  </Button>
                ) : undefined
              }
            />
            <PanelBody>
              <QueryResults queryRun={queryRun} />
            </PanelBody>
          </Panel>
        </div>

        <aside className="rail" aria-label={t("query-writer.reporting-cubes", "Reporting cubes")}>
          <Panel aria-labelledby="qw-schema-title">
            <PanelHead
              title={t("query-writer.reporting-cubes", "Reporting cubes")}
              id="qw-schema-title"
              meta={t("query-writer.views-cubes-read-only", "{views} cubes · Read only", { views: views.length })}
            />
            <PanelBody>
              {views.length === 0 && !schemaQuery.isLoading ? (
                <span className="cell-sub">{t("query-writer.no-reporting-cubes-available", "No reporting cubes available.")}</span>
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
                      <div className="qw-control-row">
                        <Button
                          size="sm"
                          data-testid={`qw-rail-cube-${view.name}`}
                          disabled={mode === "BUILDER" && view.name === effectiveBuilder.view}
                          onClick={() => {
                            if (mode === "BUILDER") {
                              selectBuilderCube(view.name);
                            } else {
                              insertAtCursor(`SELECT * FROM ${view.name}`);
                            }
                          }}
                        >
                          {mode === "BUILDER"
                            ? view.name === effectiveBuilder.view
                              ? t("query-writer.selected-cube", "Selected cube")
                              : t("query-writer.use-this-cube", "Use this cube")
                            : t("query-writer.insert-view", "Insert view")}
                        </Button>
                      </div>
                    </div>
                    <ul className="qw-schema-cols">
                      {businessColumns.map((column) => (
                        <li key={column.name}>
                          <Button
                            variant="text"
                            size="sm"
                            data-testid={`qw-rail-column-${view.name}-${column.name}`}
                            disabled={mode === "BUILDER" && !canAddRailColumn(view.name, column)}
                            title={mode === "BUILDER" && !canAddRailColumn(view.name, column) ? t("query-writer.rail-column-builder-hint", "In Builder, select this cube, then add the column as a plain field. Grouped reports and totals take columns in the builder steps.") : undefined}
                            onClick={() => {
                              if (mode === "RAW") {
                                insertAtCursor(column.name);
                              } else {
                                addRailField(column.name);
                              }
                            }}
                          >
                            {column.name}
                          </Button>
                          <span className="qw-col-type">
                            {column.category}
                            {column.category === "jsonb"
                              ? ` · ${t("query-writer.not-in-builder", "Not in builder")}`
                              : ""}
                          </span>
                        </li>
                      ))}
                      {idColumns.length > 0 ? (
                        <li
                          className="qw-schema-group"
                          data-testid={`qw-schema-id-group-${view.name}`}
                        >
                          {t("query-writer.id-columns-raw-join-only", "ID columns · Raw join only")}
                        </li>
                      ) : null}
                      {idColumns.map((column) => (
                        <li key={column.name}>
                          <Button
                            variant="text"
                            size="sm"
                            data-testid={`qw-rail-column-${view.name}-${column.name}`}
                            disabled={mode === "BUILDER" && !canAddRailColumn(view.name, column)}
                            title={mode === "BUILDER" && !canAddRailColumn(view.name, column) ? t("query-writer.rail-column-builder-hint", "In Builder, select this cube, then add the column as a plain field. Grouped reports and totals take columns in the builder steps.") : undefined}
                            onClick={() => {
                              if (mode === "RAW") {
                                insertAtCursor(column.name);
                              } else {
                                addRailField(column.name);
                              }
                            }}
                          >
                            {column.name}
                          </Button>
                          <span className="qw-col-type">
                            {column.category} · {column.category === "jsonb" ? t("query-writer.id-not-in-builder", "ID · Not in builder") : t("query-writer.id", "ID")}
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
          title={t("query-writer.saved-queries", "Saved queries")}
          id="qw-saved-title"
          meta={t(
            "query-writer.saved-queries-saved-click-to-load",
            "{savedQueries} saved · Click to load",
            { savedQueries: savedQueries.length },
          )}
        />
        <DataTable
          columns={savedColumns}
          rows={savedQueries}
          getRowKey={(row) => row.id}
          onRowClick={loadSaved}
          caption={t(
            "query-writer.saved-queries-visible-to-you-your-own",
            "Saved queries visible to you: your own plus queries shared by others. Click a row to load it.",
          )}
          emptyTitle={t("query-writer.no-saved-queries", "No saved queries")}
          emptyMessage={t(
            "query-writer.save-a-query-to-reuse-it-later",
            "Save a query to reuse it later. Saved queries are private until shared.",
          )}
        />
        {savedQueriesQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {queryErrorMessage(
                savedQueriesQuery.error,
                t("query-writer.saved-queries-could-not-be-loaded", "Saved queries could not be loaded."),
              )}
            </div>
          </PanelBody>
        ) : null}
      </Panel>

      <Panel aria-labelledby="qw-history-title">
        <PanelHead
          title={t("query-writer.run-history", "Run history")}
          id="qw-history-title"
          meta={t(
            "query-writer.runs-runs-click-for-detail",
            "{runs} runs · Click for detail",
            { runs: runs.length },
          )}
        />
        <DataTable
          columns={runColumns}
          rows={runs}
          getRowKey={(row) => row.id}
          onRowClick={setHistoryDetail}
          caption={t(
            "query-writer.audited-query-run-history-actor-scope-applies",
            "Audited query run history: actor scope applies (your runs, or every run with reports:query:manage).",
          )}
          emptyTitle={t("query-writer.no-runs-yet", "No runs yet")}
          emptyMessage={t(
            "query-writer.every-run-including-blocked-and-timed-out",
            "Every run — including blocked and timed-out ones — is recorded here.",
          )}
        />
        <div className="panel-body">
          <span className="cell-sub">
            {t(
              "query-writer.click-a-row-for-the-full-statement",
              "Click a row for the full statement and parameters · Every run is audited · Result rows are never stored.",
            )}
          </span>
        </div>
        {runsQuery.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {queryErrorMessage(
                runsQuery.error,
                t("query-writer.run-history-could-not-be-loaded", "Run history could not be loaded."),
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
              {mode === "BUILDER" ? t("query-writer.saved-builder-query", "Saved builder query") : t("query-writer.saved-raw-query", "Saved raw query")}
            </span>
            <h2 id={saveTitleId} className="dialog-title">
              {updatingLoaded ? t("query-writer.update-saved-query", "Update saved query") : t("query-writer.save-query", "Save query")}
            </h2>
          </div>
          <IconButton
            label={t("query-writer.close-save-dialog", "Close save dialog")}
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
              {saveError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="qw-save-name">{t("query-writer.name", "Name *")}</label>
            <Input
              id="qw-save-name"
              data-testid="qw-save-name"
              value={saveName}
              disabled={saveMutation.isPending}
              onChange={(event) => setSaveName(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="qw-save-description">{t("common.description", "Description")}</label>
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
              <label htmlFor="qw-save-shared">{t("query-writer.share-with-other-reporters", "Share with other reporters")}</label>
              <label className="check-control" htmlFor="qw-save-shared">
                <input
                  id="qw-save-shared"
                  data-testid="qw-save-shared"
                  type="checkbox"
                  checked={saveShared}
                  disabled={saveMutation.isPending}
                  onChange={(event) => setSaveShared(event.target.checked)}
                />
                <span>{saveShared ? t("query-writer.shared", "Shared") : t("query-writer.private", "Private")}</span>
              </label>
            </div>
          ) : (
            <p className="field-hint">
              {t(
                "query-writer.saved-queries-are-private-sharing-requires-reports",
                "Saved queries are private. Sharing requires reports:query:manage.",
              )}
            </p>
          )}
          {updatingLoaded ? (
            <p className="field-hint">
              {t(
                "query-writer.saving-updates-the-loaded-query-loaded-saved",
                "Saving updates the loaded query “{loadedSaved}",
                { loadedSaved: loadedSaved?.name },
              )}”.
            </p>
          ) : (
            <p className="field-hint">{t("query-writer.saving-creates-a-new-saved-query", "Saving creates a new saved query.")}</p>
          )}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setSaveOpen(false)}
            disabled={saveMutation.isPending}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="qw-save-submit"
            disabled={saveMutation.isPending}
            onClick={submitSave}
          >
            {saveMutation.isPending ? t("common.action-saving", "Saving…") : t("query-writer.save-query", "Save query")}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("query-writer.delete-saved-query", "Delete saved query")}
        description={
          deleteTarget
            ? t(
              "query-writer.delete-delete-target-run-history-stays-this-cannot",
              "Delete “{deleteTarget}”. Run history stays; this cannot be undone.",
              { deleteTarget: deleteTarget.name },
            )
            : ""
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busyLabel={t("query-writer.action-deleting", "Deleting…")}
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
            <span className="dialog-eyebrow">{t("query-writer.run-history", "Run history")}</span>
            <h2 id={historyTitleId} className="dialog-title">
              {sentenceCase(historyDetail?.outcome) ?? t("common.run", "Run")}{" "}
              {historyDetail ? `· ${historyDetail.mode.toLowerCase()}` : ""}
            </h2>
          </div>
          <IconButton
            label={t("query-writer.close-run-detail", "Close run detail")}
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
              {historyDetail.truncated ? t(
                "query-writer.rows-duration-ms-ms",
                "+ rows · {durationMs} ms",
                { durationMs: historyDetail.duration_ms },
              ) : t(
                "query-writer.rows-duration-ms-ms-2",
                "rows · {durationMs} ms",
                { durationMs: historyDetail.duration_ms },
              )}
            </p>
            {historyDetail.error_code ? (
              <div className="error-state" role="alert">
                {historyDetail.error_code}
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
          <Button onClick={() => setHistoryDetail(null)}>{t("common.action-close", "Close")}</Button>
        </div>
      </Dialog>
    </>
  );
}
