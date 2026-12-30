import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Eye, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t, tn } from "@/lib/labels";

import {
  commitIssues,
  commitSession,
  discardSession,
  planCounts,
  planOf,
  type ImportDefinition,
  type LoadSessionFile,
} from "./api";
import { LoadFileRows } from "./file-rows";
import { IssuesTable } from "./import-views";
import {
  fileStatusTone,
  fileStatusWord,
  importModeWord,
  sessionCanCommit,
} from "./import-words";
import { Notice } from "./notice";
import { importKeys } from "./queries";
import { ValidationResult } from "./validation-result";

interface CommitFileSummaryProps {
  file: LoadSessionFile;
  definitions: ImportDefinition[];
  onViewBatch: (batchId: string) => void;
}

function CommitFileSummary({
  file,
  definitions,
  onViewBatch,
}: CommitFileSummaryProps) {
  const definition = definitions.find(
    (item) => item.key === file.definition_key,
  );
  const plan = planOf(file.execution_plan);
  const counts = planCounts(plan);
  const documentCount = (plan?.documents ?? []).length;
  const createsInChange =
    counts.create > 0 && (file.mode === "UPDATE" || file.mode === "UPSERT");
  const isCommitted = file.status === "COMMITTED";
  const batchId = file.import_batch_id;

  return (
    <li className="imports-commit-file">
      <h3>{file.file_name}</h3>
      <p className="imports-file-meta">
        <StatusPill tone={fileStatusTone(file.status)}>
          {fileStatusWord(file.status)}
        </StatusPill>
        <span>
          {t("imports.file-revision", "Revision {revision}", {
            revision: file.revision,
          })}
        </span>
        <span>{importModeWord(file.mode)}</span>
        <span>{definition?.label ?? file.definition_key}</span>
      </p>

      {isCommitted ? (
        <Notice
          tone="success"
          title={t("imports.load-committed-title", "Load committed")}
          testId="import-committed-success"
        >
          <p>
            {t("imports.committed-file-summary", "{name} was committed.", {
              name: file.file_name,
            })}
          </p>
          <p>
            {tn("imports.valid-rows-loaded", file.valid_row_count, {
              one: "{count} valid row was loaded.",
              other: "{count} valid rows were loaded.",
            })}
          </p>
          {batchId ? (
            <p data-testid="import-batch-reference">
              {t("imports.committed-batch-reference", "Batch {id}", {
                id: batchId,
              })}
            </p>
          ) : null}
          <div className="imports-actions">
            {batchId ? (
              <Button onClick={() => onViewBatch(batchId)}>
                <Eye aria-hidden="true" data-icon="inline-start" />
                {t("imports.view-batch-detail", "View batch detail")}
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}

      {!isCommitted ? (
        <>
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
          {documentCount > 0 ? (
            <dl className="kv">
              <dt>{t("imports.plan-documents-count", "Documents")}</dt>
              <dd>{documentCount}</dd>
            </dl>
          ) : null}
          {createsInChange ? (
            <p className="import-warning" role="status">
              {t(
                "imports.plan-creates-warning",
                "This plan creates records. A batch that creates records cannot be reversed.",
              )}
            </p>
          ) : null}
          {file.status === "VALIDATED" ? <ValidationResult file={file} /> : null}
        </>
      ) : null}
    </li>
  );
}

export interface CommitStepProps {
  definitions: ImportDefinition[];
  files: LoadSessionFile[];
  sessionId: string | null;
  onViewBatch: (batchId: string) => void;
}

export function CommitStep({
  definitions,
  files,
  sessionId,
  onViewBatch,
}: CommitStepProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [discardOpen, setDiscardOpen] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitFailedIssues, setCommitFailedIssues] = useState<Parameters<
    typeof IssuesTable
  >[0]["issues"] | null>(null);

  const canCommit = sessionCanCommit(files);
  const uncommitted = files.filter((file) => file.status !== "COMMITTED");

  const invalidateAll = async () => {
    // The parent key refetches the session and its list once each.
    await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
    await queryClient.invalidateQueries({ queryKey: ["imports", "batches"] });
  };

  const commitMutation = useMutation({
    mutationFn: (key: string) => commitSession(sessionId as string, key),
    onSuccess: async (result) => {
      setCommitOpen(false);
      setCommitError(null);
      setCommitFailedIssues(null);
      if (result.failed_file_id) {
        showToast(
          t(
            "imports.commit-partial",
            "Some files were committed. A later file failed and the rest are blocked.",
          ),
        );
      } else {
        showToast(t("imports.commit-done", "Load committed."));
      }
      await invalidateAll();
    },
    onError: (error) => {
      const issues = commitIssues(error);
      setCommitFailedIssues(issues.length > 0 ? issues : null);
      setCommitError(
        apiErrorMessage(
          error,
          t("imports.commit-failed", "The load could not be committed."),
        ),
      );
    },
  });

  const discardMutation = useMutation({
    mutationFn: (key: string) => discardSession(sessionId as string, key),
    onSuccess: async () => {
      setDiscardOpen(false);
      showToast(t("imports.session-discarded", "Load discarded."));
      await invalidateAll();
    },
    onError: (error) =>
      setCommitError(
        apiErrorMessage(
          error,
          t("imports.session-discard-failed", "The load could not be discarded."),
        ),
      ),
  });

  return (
    <>
      <Panel aria-labelledby="import-commit-step-title">
        <PanelHead
          id="import-commit-step-title"
          title={t("imports.step-commit", "Commit")}
          meta={t("imports.commit-step-meta", "One audited batch per file")}
        />
        <PanelBody>
          <div className="imports-stack">
            {files.length === 0 ? (
              <Notice tone="info" title={t("imports.no-files-yet", "No files yet")}>
                <p>
                  {t(
                    "imports.nothing-to-commit",
                    "There is nothing to commit yet. Upload and validate a file first.",
                  )}
                </p>
              </Notice>
            ) : null}

            <LoadFileRows files={files} definitions={definitions} />

            <ol className="imports-commit-list">
              {files.map((file) => (
                <CommitFileSummary
                  key={file.id}
                  file={file}
                  definitions={definitions}
                  onViewBatch={onViewBatch}
                />
              ))}
            </ol>

            {commitError ? (
              <Notice tone="danger" title={t("imports.commit-failed-title", "Commit failed")}>
                <p>{commitError}</p>
              </Notice>
            ) : null}
            {commitFailedIssues && commitFailedIssues.length > 0 ? (
              <>
                <h3>{t("imports.commit-issues-heading", "Commit issues")}</h3>
                <IssuesTable issues={commitFailedIssues} />
              </>
            ) : null}
          </div>
        </PanelBody>
        {uncommitted.length > 0 ? (
          <PanelFoot>
            <span className="cell-sub">
              {canCommit
                ? t(
                    "imports.commit-ready-hint",
                    "Every file is validated at its current revision. Committing writes one audited batch per file.",
                  )
                : t(
                    "imports.commit-waiting-hint",
                    "Commit is available once every file is validated at its current revision.",
                  )}
            </span>
            <Button
              variant="danger"
              disabled={discardMutation.isPending}
              onClick={() => setDiscardOpen(true)}
            >
              <X aria-hidden="true" data-icon="inline-start" />
              {t("imports.discard-load", "Discard load")}
            </Button>
            <Button
              variant="primary"
              disabled={!canCommit || commitMutation.isPending}
              onClick={() => setCommitOpen(true)}
            >
              <CheckCircle2 aria-hidden="true" data-icon="inline-start" />
              {t("imports.commit-load", "Commit load")}
            </Button>
          </PanelFoot>
        ) : null}
      </Panel>

      <ConfirmDialog
        open={commitOpen}
        title={t("imports.commit-load-title", "Commit this load?")}
        description={t(
          "imports.commit-load-description",
          "Every validated file is written as one audited batch. Check the counts above before you commit.",
        )}
        confirmLabel={t("imports.commit-load", "Commit load")}
        confirmVariant="primary"
        busy={commitMutation.isPending}
        busyLabel={t("imports.committing", "Committing…")}
        error={commitError}
        onConfirm={() => commitMutation.mutate(crypto.randomUUID())}
        onClose={() => setCommitOpen(false)}
      />
      <ConfirmDialog
        open={discardOpen}
        title={t("imports.discard-load-title", "Discard this load?")}
        description={t(
          "imports.discard-load-description",
          "Uncommitted files will be removed. Files already committed stay committed.",
        )}
        confirmLabel={t("imports.discard-load", "Discard load")}
        busy={discardMutation.isPending}
        busyLabel={t("imports.discarding-load", "Discarding…")}
        error={commitError}
        onConfirm={() => discardMutation.mutate(crypto.randomUUID())}
        onClose={() => setDiscardOpen(false)}
      />
    </>
  );
}
