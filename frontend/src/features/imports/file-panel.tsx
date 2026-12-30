import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Play, ScanSearch, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

import {
  cleanlinessOf,
  columnProfileOf,
  discardSessionFile,
  issuesOf,
  planOf,
  profileSessionFile,
  putSessionMapping,
  validateSessionFile,
  type ImportDefinition,
  type LoadSessionFile,
  type MappingPayload,
} from "./api";
import { IssuesTable, PlanDocumentsTable, PlanSummary } from "./import-views";
import { fileStatusTone, fileStatusWord } from "./import-words";
import { MappingEditor } from "./mapping-editor";
import { importKeys, mappingProfilesQueryOptions } from "./queries";

interface ProfileRow {
  source: string;
  missingPercent: string;
  uniqueCount: number;
  whitespace: number;
  samples: string;
}

function modeWord(mode: string): string {
  switch (mode) {
    case "CREATE":
      return t("imports.mode-create", "Create");
    case "UPDATE":
      return t("imports.mode-update", "Update");
    case "UPSERT":
      return t("imports.mode-upsert", "Create or update");
    default:
      return sentenceCase(mode);
  }
}

export interface FilePanelProps {
  file: LoadSessionFile;
  definition: ImportDefinition | undefined;
}

export function FilePanel({ file, definition }: FilePanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [discardOpen, setDiscardOpen] = useState(false);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const sessionId = file.session_id;
  const profilesQuery = useQuery(
    mappingProfilesQueryOptions(file.definition_key),
  );

  const invalidateSession = async () => {
    await queryClient.invalidateQueries({
      queryKey: importKeys.session(sessionId),
    });
    await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
  };

  const profileMutation = useMutation({
    mutationFn: (key: string) => profileSessionFile(sessionId, file.id, key),
    onSuccess: async () => {
      setActionError(null);
      await invalidateSession();
    },
    onError: (error) =>
      setActionError(
        apiErrorMessage(
          error,
          t("imports.profile-failed", "The file could not be profiled."),
        ),
      ),
  });

  const mappingMutation = useMutation({
    mutationFn: (args: { payload: MappingPayload; key: string }) =>
      putSessionMapping(sessionId, file.id, args.payload, args.key),
    onSuccess: async () => {
      setMappingError(null);
      showToast(t("imports.mapping-saved", "Mapping saved."));
      await invalidateSession();
    },
    onError: (error) =>
      setMappingError(
        apiErrorMessage(
          error,
          t("imports.mapping-save-failed", "The mapping could not be saved."),
        ),
      ),
  });

  const validateMutation = useMutation({
    mutationFn: (key: string) => validateSessionFile(sessionId, file.id, key),
    onSuccess: async () => {
      setActionError(null);
      await invalidateSession();
    },
    onError: (error) =>
      setActionError(
        apiErrorMessage(
          error,
          t("imports.validate-failed", "The file could not be validated."),
        ),
      ),
  });

  const discardMutation = useMutation({
    mutationFn: (key: string) => discardSessionFile(sessionId, file.id, key),
    onSuccess: async () => {
      setDiscardOpen(false);
      showToast(t("imports.file-discarded", "File discarded."));
      await invalidateSession();
    },
    onError: (error) =>
      setActionError(
        apiErrorMessage(
          error,
          t("imports.file-discard-failed", "The file could not be discarded."),
        ),
      ),
  });

  const cleanliness = cleanlinessOf(file);
  const hasCleanliness = Object.keys(cleanliness).length > 0;
  const scoreText =
    cleanliness.score === null || cleanliness.score === undefined
      ? t("imports.cleanliness-not-available", "Not available")
      : `${cleanliness.score}%`;

  const profileRows: ProfileRow[] = Object.entries(columnProfileOf(file)).map(
    ([source, entry]) => ({
      source,
      missingPercent:
        entry.missing_percent === undefined
          ? ""
          : `${entry.missing_percent}%`,
      uniqueCount: entry.unique_count ?? 0,
      whitespace: entry.whitespace_issues ?? 0,
      samples: (entry.samples ?? []).join(", "),
    }),
  );

  const profileColumns: DataTableColumn<ProfileRow>[] = [
    {
      key: "source",
      header: t("imports.profile-column", "Source column"),
      render: (row) => row.source,
    },
    {
      key: "missing",
      header: t("imports.profile-missing", "Missing"),
      numeric: true,
      render: (row) => row.missingPercent,
    },
    {
      key: "unique",
      header: t("imports.profile-unique", "Unique values"),
      numeric: true,
      render: (row) => row.uniqueCount,
    },
    {
      key: "whitespace",
      header: t("imports.profile-whitespace", "Spaces to trim"),
      numeric: true,
      render: (row) => row.whitespace,
    },
    {
      key: "samples",
      header: t("imports.profile-samples", "Examples"),
      render: (row) => row.samples,
    },
  ];

  const plan = planOf(file.execution_plan);
  const isCommitted = file.status === "COMMITTED";
  const isDiscarded = file.status === "DISCARDED";
  const isValidating =
    file.status === "VALIDATING" ||
    file.job_status === "RUNNING" ||
    file.job_status === "QUEUED";
  const profileSignature = Object.keys(columnProfileOf(file)).join(",");
  const definitionLabel = definition?.label ?? file.definition_key;

  return (
    <Panel aria-labelledby={`import-file-${file.id}`}>
      <PanelHead
        id={`import-file-${file.id}`}
        title={file.file_name}
        meta={
          <span className="imports-file-meta">
            <StatusPill tone={fileStatusTone(file.status)}>
              {fileStatusWord(file.status)}
            </StatusPill>
            <span>
              {t("imports.file-revision", "Revision {revision}", {
                revision: file.revision,
              })}
            </span>
          </span>
        }
      />
      <PanelBody>
        <div className="imports-stack">
          <dl className="kv">
            <dt>{t("imports.file-kind", "Kind of file")}</dt>
            <dd>
              {definitionLabel}
              <span className="cell-sub">{file.definition_key}</span>
            </dd>
          </dl>
          <dl className="kv">
            <dt>{t("imports.file-mode", "Mode")}</dt>
            <dd>{modeWord(file.mode)}</dd>
          </dl>
          {file.status === "VALIDATED" || file.status === "FAILED" || isCommitted ? (
            <>
              <dl className="kv">
                <dt>{t("imports.file-valid-rows", "Valid rows")}</dt>
                <dd>{file.valid_row_count}</dd>
              </dl>
              <dl className="kv">
                <dt>{t("imports.file-errors-warnings-skips", "Errors, warnings, skipped")}</dt>
                <dd>
                  {t("imports.counts-errors-warnings-skips", "{errors}, {warnings}, {skips}", {
                    errors: file.error_count,
                    warnings: file.warning_count,
                    skips: file.skip_count,
                  })}
                </dd>
              </dl>
            </>
          ) : null}
          {isValidating ? (
            <p className="cell-sub" role="status" data-testid="import-file-job-progress">
              {t("imports.validating-progress", "Validation is running. Progress {progress}%", {
                progress: file.job_progress ?? 0,
              })}
            </p>
          ) : null}
          {actionError ? (
            <div className="error-state" role="alert">
              {actionError}
            </div>
          ) : null}

          {!isDiscarded && !isCommitted ? (
            <>
              <h3>{t("imports.profile-heading", "File profile")}</h3>
              <p className="cell-sub">
                {t(
                  "imports.profile-hint",
                  "A look at each column in your file before mapping. It has no cleanliness score.",
                )}
              </p>
              <div className="imports-actions">
                <Button
                  disabled={profileMutation.isPending}
                  onClick={() => profileMutation.mutate(crypto.randomUUID())}
                >
                  <ScanSearch aria-hidden="true" data-icon="inline-start" />
                  {profileMutation.isPending
                    ? t("imports.profiling", "Profiling…")
                    : t("imports.profile-file", "Profile file")}
                </Button>
              </div>
              {profileRows.length > 0 ? (
                <DataTable
                  columns={profileColumns}
                  rows={profileRows}
                  getRowKey={(row) => row.source}
                  caption={t(
                    "imports.profile-caption",
                    "Missing, unique and example values per source column.",
                  )}
                />
              ) : null}

              <MappingEditor
                key={`${file.id}-${file.revision}-${profileSignature}`}
                file={file}
                definition={definition}
                profiles={profilesQuery.data ?? []}
                saving={mappingMutation.isPending}
                saveError={mappingError}
                onSave={(payload) =>
                  mappingMutation.mutate({ payload, key: crypto.randomUUID() })
                }
              />

              {hasCleanliness ? (
                <>
                  <h3>{t("imports.cleanliness-heading", "Cleanliness")}</h3>
                  <dl className="kv">
                    <dt>{t("imports.cleanliness-score", "Score")}</dt>
                    <dd data-testid="import-cleanliness-score">{scoreText}</dd>
                  </dl>
                  <dl className="kv">
                    <dt>{t("imports.cleanliness-missing", "Missing cells")}</dt>
                    <dd>{cleanliness.missing ?? 0}</dd>
                  </dl>
                  <dl className="kv">
                    <dt>{t("imports.cleanliness-invalid", "Invalid cells")}</dt>
                    <dd>{cleanliness.invalid ?? 0}</dd>
                  </dl>
                  <dl className="kv">
                    <dt>{t("imports.cleanliness-inconsistent", "Inconsistent cells")}</dt>
                    <dd>{cleanliness.inconsistent ?? 0}</dd>
                  </dl>
                  <dl className="kv">
                    <dt>{t("imports.cleanliness-scored", "Scored cells")}</dt>
                    <dd>{cleanliness.scored_cell_count ?? 0}</dd>
                  </dl>
                  <p className="cell-sub">
                    {t(
                      "imports.cleanliness-hint",
                      "The score is for guidance only. It never blocks a load.",
                    )}
                  </p>
                </>
              ) : null}

              <div className="imports-actions">
                <Button
                  disabled={validateMutation.isPending || isValidating}
                  onClick={() => validateMutation.mutate(crypto.randomUUID())}
                >
                  <Play aria-hidden="true" data-icon="inline-start" />
                  {validateMutation.isPending
                    ? t("imports.validating", "Validating…")
                    : t("imports.validate-file", "Validate")}
                </Button>
                <Button variant="danger" onClick={() => setDiscardOpen(true)}>
                  <X aria-hidden="true" data-icon="inline-start" />
                  {t("imports.discard-file", "Discard file")}
                </Button>
              </div>
            </>
          ) : null}

          {file.issues.length > 0 ? (
            <>
              <h3>{t("imports.issues-heading", "Issues")}</h3>
              <IssuesTable issues={issuesOf(file)} />
            </>
          ) : null}

          {plan ? (
            <>
              <h3>{t("imports.plan-heading", "Execution plan")}</h3>
              {(plan.documents ?? []).length > 0 ? (
                <>
                  <h3>{t("imports.documents-heading", "Documents")}</h3>
                  <PlanDocumentsTable
                    documents={plan.documents ?? []}
                    issues={issuesOf(file)}
                  />
                </>
              ) : null}
              {(plan.documents ?? []).length === 0 ||
              (plan.operations ?? []).length > 0 ? (
                <PlanSummary plan={plan} mode={file.mode} />
              ) : null}
            </>
          ) : null}

          {file.status === "VALIDATED" ? (
            <p className="cell-sub" role="status">
              <CheckCircle2 aria-hidden="true" data-icon="inline-start" />
              {t(
                "imports.file-validated-ready",
                "Validated. This file can be committed with the session.",
              )}
            </p>
          ) : null}
        </div>
      </PanelBody>
      <ConfirmDialog
        open={discardOpen}
        title={t("imports.discard-file-title", "Discard this file?")}
        description={t(
          "imports.discard-file-description",
          "The uploaded file and its mapping will be removed from this load. Committed files are not affected.",
        )}
        confirmLabel={t("imports.discard-file", "Discard file")}
        busy={discardMutation.isPending}
        busyLabel={t("imports.discarding-file", "Discarding…")}
        error={actionError}
        onConfirm={() => discardMutation.mutate(crypto.randomUUID())}
        onClose={() => setDiscardOpen(false)}
      />
    </Panel>
  );
}
