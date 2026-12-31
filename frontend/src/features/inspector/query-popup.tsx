import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink, Play, Save, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import {
  createSavedQuery,
  queryErrorMessage,
  viewCubeFor,
  type QuerySchemaOut,
} from "@/features/query-writer/api";
import { openInQueryWriter } from "@/features/query-writer/handover";
import {
  querySchemaQueryOptions,
  queryWriterKeys,
} from "@/features/query-writer/queries";
import { QueryParameters } from "@/features/query-writer/query-parameters";
import { QueryResults } from "@/features/query-writer/query-results";
import { SqlEditor } from "@/features/query-writer/sql-editor";
import {
  parseRowLimit,
  rawRunPayload,
  useQueryRun,
} from "@/features/query-writer/use-query-run";
import { t } from "@/lib/labels";

import { inspectorRecordQuery } from "./api";
import { recordHeading } from "./format";
import { startingSql, viewsFor } from "./query-views";
import type { RecordRef } from "./record-types";

/** What the user has written, kept while the popup is closed. */
export interface QueryDraft {
  recordId: string | null;
  view: string | null;
  sql: string;
  params: Record<string, string>;
}

export interface QueryPopupProps {
  titleId: string;
  record: RecordRef | null;
  draft: QueryDraft | null;
  onDraftChange: (draft: QueryDraft) => void;
  permissions: string[];
  onClose: () => void;
}

/** The content of the Query popup. It has no way to run SQL of its own (INS-06). */
export default function QueryPopup({
  titleId,
  record,
  permissions,
  onClose,
  ...draftProps
}: QueryPopupProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const schemaQuery = useQuery(querySchemaQueryOptions());
  const schema = schemaQuery.data;

  useEffect(() => titleRef.current?.focus(), []);

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("inspector.record-inspector", "Record inspector")}</span>
          <h2 id={titleId} className="dialog-title" ref={titleRef} tabIndex={-1}>
            {t("inspector.query", "Query")}{record ? <RecordCode record={record} /> : null}
          </h2>
        </div>
        <IconButton label={t("inspector.close-query", "Close query")} onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      {schema?.configured ? (
        <QueryWorkspace
          schema={schema}
          record={record}
          canRun={permissions.includes("reports:query:run")}
          canSave={permissions.includes("reports:query:save")}
          {...draftProps}
        />
      ) : (
        <div className="dialog-body">
          {schema ? (
            <div className="error-state" role="alert">
              {t(
                "inspector.queries-are-not-set-up-on-this",
                "Queries are not set up on this system: the read-only reporting login is missing. Everything else still works.",
              )}
            </div>
          ) : schemaQuery.isError ? (
            <div className="error-state" role="alert">
              {queryErrorMessage(schemaQuery.error, t(
                "inspector.the-reporting-views-could-not-be-loaded",
                "The reporting views could not be loaded.",
              ))}
            </div>
          ) : (
            <p role="status">{t("common.loading-2", "Loading…")}</p>
          )}
        </div>
      )}
    </>
  );
}

function RecordCode({ record }: { record: RecordRef }) {
  const { data } = useQuery(inspectorRecordQuery(record));
  return data ? <> {recordHeading(data).code}</> : null;
}

function QueryWorkspace({
  schema,
  record,
  draft: savedDraft,
  onDraftChange,
  canRun,
  canSave,
}: Pick<QueryPopupProps, "record" | "draft" | "onDraftChange"> & {
  schema: QuerySchemaOut;
  canRun: boolean;
  canSave: boolean;
}) {
  const [rowLimit, setRowLimit] = useState("");
  const [saving, setSaving] = useState(false);
  const queryRun = useQueryRun();
  const { limits } = schema;
  const views = viewsFor(schema.views, record);
  const recordId = record?.id ?? null;
  // Reporting views carry no UUID columns (issue 198), so the starting
  // query binds the record's natural key (its code or document number),
  // which the inspector record itself provides.
  const { data: recordData } = useQuery({
    ...inspectorRecordQuery(record ?? { type: "customer", id: "" }),
    enabled: record !== null,
  });
  const recordKey = recordData ? recordHeading(recordData).code : null;

  const draftFor = (view: (typeof views)[number] | undefined): QueryDraft => ({
    recordId,
    view: view?.name ?? null,
    sql: view ? startingSql(view, record) : "",
    params: recordKey ? { record_id: recordKey } : {},
  });
  // A record starts on its own view; another page starts empty.
  const draft =
    savedDraft?.recordId === recordId
      ? savedDraft
      : draftFor(record ? views[0] : undefined);

  const completions = useMemo(
    () =>
      Object.fromEntries(
        schema.views.map((view) => [view.name, view.columns.map((column) => column.name)]),
      ),
    [schema.views],
  );

  const run = () => {
    if (!draft.sql.trim()) {
      queryRun.setRunError(t("inspector.choose-a-view-or-enter-a-select", "Choose a view or enter a SELECT statement."));
      return;
    }
    const limit = parseRowLimit(rowLimit, limits.max_limit);
    const payload =
      typeof limit === "string" ? limit : rawRunPayload(draft.sql, draft.params, limit);
    if (typeof payload === "string") {
      queryRun.setRunError(payload);
    } else {
      queryRun.run(payload);
    }
  };

  return (
    <div className="inspector-query-body">
      <nav aria-labelledby="inspector-query-views">
        <h3 id="inspector-query-views">
          {record ? t("inspector.views-with-this-type", "Views with this {type}", { type: record.type }) : t("inspector.reporting-views", "Reporting views")}
        </h3>
        <ul>
          {views.map((view) => (
            <li key={view.name}>
              <button
                type="button"
                aria-pressed={view.name === draft.view}
                onClick={() => onDraftChange(draftFor(view))}
              >
                {viewCubeFor(view.name).title}
                <code>{view.name}</code>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="inspector-query-work">
        <SqlEditor
          ariaLabel={t("inspector.sql-query", "SQL query")}
          value={draft.sql}
          completions={completions}
          onChange={(sql) => onDraftChange({ ...draft, sql })}
        />
        <QueryParameters
          sql={draft.sql}
          values={draft.params}
          onChange={(params) => onDraftChange({ ...draft, params })}
        />
        <div className="inspector-query-tools">
          {canRun ? (
            <>
              <Button variant="primary" disabled={queryRun.running} onClick={run}>
                <Play aria-hidden="true" />
                {queryRun.running ? t("inspector.action-running", "Running…") : t("inspector.action-run", "Run")}
              </Button>
              <Button
                disabled={!queryRun.lastRun || queryRun.exporting}
                onClick={queryRun.exportLast}
              >
                <Download aria-hidden="true" />
                {t("inspector.export-to-csv", "Export to CSV")}
              </Button>
            </>
          ) : (
            <p>{t(
              "inspector.you-need-the-reports-query-run-permission",
              "You need the reports:query:run permission to run queries.",
            )}</p>
          )}
          {canSave ? (
            <Button aria-expanded={saving} onClick={() => setSaving(!saving)}>
              <Save aria-hidden="true" />
              {t("common.action-save", "Save")}
            </Button>
          ) : null}
          <Button onClick={() => openInQueryWriter(draft)}>
            <ExternalLink aria-hidden="true" />
            {t("inspector.open-in-query-writer", "Open in Query Writer")}
            <span className="sr-only"> {t("inspector.opens-in-a-new-tab", "(opens in a new tab)")}</span>
          </Button>
          {canRun ? (
            <label>
              {t("inspector.row-limit", "Row limit")}
              <Input
                inputMode="numeric"
                placeholder={t(
                  "inspector.default-limit-up-to-max-limit",
                  "{defaultLimit}, up to {maxLimit}",
                  { defaultLimit: limits.default_limit, maxLimit: limits.max_limit },
                )}
                value={rowLimit}
                onChange={(event) => setRowLimit(event.target.value)}
              />
            </label>
          ) : null}
        </div>
        {saving ? <SaveQuery sql={draft.sql} /> : null}
        <QueryResults queryRun={queryRun} />
      </div>
    </div>
  );
}

/** Saves the SQL as a private query. Sharing it is done in Query Writer. */
function SaveQuery({ sql }: { sql: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const save = useMutation({
    mutationFn: createSavedQuery,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryWriterKeys.saved() }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ name: name.trim(), mode: "RAW", sql_text: sql });
  };

  if (save.isSuccess) {
    return <p role="status">{t(
      "inspector.saved-as-name-find-it-in-query",
      "Saved as “{name}”. Find it in Query Writer.",
      { name: save.data.name },
    )}</p>;
  }
  return (
    <form onSubmit={submit}>
      <div className="inspector-query-tools">
        <label>
          {t("inspector.query-name", "Query name")}
          <Input
            className="is-wide"
            autoFocus
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          disabled={save.isPending || !name.trim() || !sql.trim()}
        >
          {t("inspector.save-query", "Save query")}
        </Button>
      </div>
      {save.isError ? (
        <div className="error-state" role="alert">
          {queryErrorMessage(save.error, t("inspector.the-query-could-not-be-saved", "The query could not be saved."))}
        </div>
      ) : null}
    </form>
  );
}
