import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Play, ScanSearch, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t, tn } from "@/lib/labels";

import {
  columnProfileOf,
  issuesOf,
  planOf,
  profileSessionFile,
  putSessionMapping,
  validateSessionFile,
  type ImportDefinition,
  type LoadSessionFile,
  type MappingPayload,
} from "./api";
import { downloadIssuesCsv } from "./issue-csv";
import { IssuesTable, PlanDocumentsTable, PlanSummary } from "./import-views";
import { fileStatusTone, fileStatusWord, importModeWord, sessionCanCommit } from "./import-words";
import { MappingEditor } from "./mapping-editor";
import { Notice } from "./notice";
import { importKeys, mappingProfilesQueryOptions } from "./queries";
import { CleanlinessFacts, ValidationResult } from "./validation-result";

interface ProfileRow {
  source: string;
  missingPercent: string;
  uniqueCount: number;
  whitespace: number;
  samples: string;
}

function profileColumns(): DataTableColumn<ProfileRow>[] {
  return [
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
      className: "imports-wrap-cell",
      render: (row) => row.samples,
    },
  ];
}

export interface FixStepProps {
  definitions: ImportDefinition[];
  files: LoadSessionFile[];
  fileId: string;
  onSelectFile: (fileId: string) => void;
  onContinueToCommit: () => void;
  onDiscardFile: (file: LoadSessionFile) => void;
}

export function FixStep({
  definitions,
  files,
  fileId,
  onSelectFile,
  onContinueToCommit,
  onDiscardFile,
}: FixStepProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const file = files.find((item) => item.id === fileId) ?? files[0] ?? null;
  const definition = definitions.find(
    (item) => item.key === file?.definition_key,
  );
  const profilesQuery = useQuery(mappingProfilesQueryOptions(file?.definition_key));

  const sessionId = file?.session_id ?? "";
  const fileIdSafe = file?.id ?? "";

  const invalidateSession = async () => {
    // The parent key refetches the session and its list once each.
    await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
  };

  const profileMutation = useMutation({
    mutationFn: (key: string) => profileSessionFile(sessionId, fileIdSafe, key),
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
      putSessionMapping(sessionId, fileIdSafe, args.payload, args.key),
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
    mutationFn: (key: string) => validateSessionFile(sessionId, fileIdSafe, key),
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

  if (!file) {
    return (
      <Panel aria-labelledby="import-fix-step-title">
        <PanelHead
          id="import-fix-step-title"
          title={t("imports.step-fix", "Fix")}
        />
        <PanelBody>
          <Notice tone="info" title={t("imports.nothing-to-fix-title", "Nothing to fix")}>
            <p>
              {t(
                "imports.nothing-to-fix-message",
                "There is no file to review. Upload and validate a file first.",
              )}
            </p>
          </Notice>
        </PanelBody>
      </Panel>
    );
  }

  const plan = planOf(file.execution_plan);
  const issues = issuesOf(file);
  const isCommitted = file.status === "COMMITTED";
  const isFailed = file.status === "FAILED";
  const canCommit = sessionCanCommit(files);
  const actionable = file.error_count > 0 || file.warning_count > 0;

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
  const profileSignature = Object.keys(columnProfileOf(file)).join(",");

  return (
    <>
      <Panel aria-labelledby="import-fix-step-title">
        <PanelHead
          id="import-fix-step-title"
          title={t("imports.step-fix", "Fix")}
          meta={
            <span className="imports-file-meta">
              <span>{file.file_name}</span>
              <StatusPill tone={fileStatusTone(file.status)}>
                {fileStatusWord(file.status)}
              </StatusPill>
              <span>
                {t("imports.file-revision", "Revision {revision}", {
                  revision: file.revision,
                })}
              </span>
              <span>{importModeWord(file.mode)}</span>
            </span>
          }
        />
        <PanelBody>
          <div className="imports-stack">
            {files.length > 1 ? (
              <Field
                label={t("imports.fix-file", "File")}
                htmlFor="import-fix-file"
              >
                <Select
                  id="import-fix-file"
                  value={file.id}
                  onChange={(event) => onSelectFile(event.target.value)}
                >
                  {files.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.file_name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}

            {isFailed ? (
              <Notice
                tone="danger"
                title={t("imports.validation-failed-title", "Validation found blocking errors")}
              >
                <p>
                  {tn("imports.validation-failed-errors", file.error_count, {
                    one: "{count} error must be fixed.",
                    other: "{count} errors must be fixed.",
                  })}
                </p>
                <p>
                  {t(
                    "imports.fix-guidance",
                    "Every issue below comes from the server. Fix the mapping or the file, then validate again.",
                  )}
                </p>
              </Notice>
            ) : null}
            {file.status === "VALIDATED" && actionable ? (
              <Notice
                tone="warning"
                title={t("imports.validated-with-warnings-title", "File is valid with items to review")}
              >
                <p>
                  {tn("imports.validated-with-warnings-found", file.warning_count, {
                    one: "{count} warning was found.",
                    other: "{count} warnings were found.",
                  })}
                </p>
                <p>
                  {t(
                    "imports.validated-with-warnings-hint",
                    "Review the issues below, then continue to commit.",
                  )}
                </p>
              </Notice>
            ) : null}
            {file.status === "VALIDATED" && !actionable ? (
              <Notice
                tone="success"
                title={t("imports.nothing-to-fix-title", "Nothing to fix")}
                testId="import-nothing-to-fix"
              >
                <p>
                  {t(
                    "imports.nothing-to-fix-message-clean",
                    "No errors or warnings were found. Continue to commit when ready.",
                  )}
                </p>
              </Notice>
            ) : null}

            {actionError ? (
              <Notice tone="danger" title={t("imports.action-failed-title", "Action failed")}>
                <p>{actionError}</p>
              </Notice>
            ) : null}

            {issues.length > 0 ? (
              <details className="imports-disclosure" open>
                <summary>
                  {tn("imports.issues-heading-count", issues.length, {
                    one: "Issues ({count})",
                    other: "Issues ({count})",
                  })}
                </summary>
                <div className="imports-disclosure-body">
                  <IssuesTable issues={issues} />
                  <div className="imports-actions">
                    <Button onClick={() => downloadIssuesCsv(file)}>
                      <Download aria-hidden="true" data-icon="inline-start" />
                      {t("imports.download-issues", "Download issues CSV")}
                    </Button>
                  </div>
                </div>
              </details>
            ) : null}

            {plan ? (
              <details className="imports-disclosure" open>
                <summary>
                  {t("imports.plan-heading", "Execution plan")}
                </summary>
                <div className="imports-disclosure-body">
                  {(plan.documents ?? []).length > 0 ? (
                    <>
                      <h3>{t("imports.documents-heading", "Documents")}</h3>
                      <PlanDocumentsTable
                        documents={plan.documents ?? []}
                        issues={issues}
                      />
                    </>
                  ) : null}
                  {(plan.documents ?? []).length === 0 ||
                  (plan.operations ?? []).length > 0 ? (
                    <PlanSummary plan={plan} mode={file.mode} />
                  ) : null}
                </div>
              </details>
            ) : null}

            {file.status === "VALIDATED" ? <ValidationResult file={file} /> : null}
            {isFailed ? <CleanlinessFacts file={file} /> : null}

            {!isCommitted ? (
              <>
                <details className="imports-disclosure" open={isFailed}>
                  <summary>
                    {t("imports.mapping-heading", "Column mapping")}
                  </summary>
                  <div className="imports-disclosure-body">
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
                  </div>
                </details>

                <details className="imports-disclosure">
                  <summary>
                    {t("imports.profile-heading", "File profile")}
                  </summary>
                  <div className="imports-disclosure-body">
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
                        columns={profileColumns()}
                        rows={profileRows}
                        getRowKey={(row) => row.source}
                        caption={t(
                          "imports.profile-caption",
                          "Missing, unique and example values per source column.",
                        )}
                      />
                    ) : null}
                  </div>
                </details>

                <div className="imports-actions imports-actions-end">
                  <Button
                    variant={canCommit ? "default" : "primary"}
                    disabled={validateMutation.isPending}
                    onClick={() => validateMutation.mutate(crypto.randomUUID())}
                  >
                    <Play aria-hidden="true" data-icon="inline-start" />
                    {validateMutation.isPending
                      ? t("imports.validating", "Validating…")
                      : t("imports.validate-again", "Validate again")}
                  </Button>
                  {canCommit ? (
                    <Button variant="primary" onClick={onContinueToCommit}>
                      {t("imports.continue-to-commit", "Continue to commit")}
                    </Button>
                  ) : null}
                  <Button variant="danger" onClick={() => onDiscardFile(file)}>
                    <X aria-hidden="true" data-icon="inline-start" />
                    {t("imports.discard-file", "Discard file")}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        </PanelBody>
      </Panel>
    </>
  );
}
