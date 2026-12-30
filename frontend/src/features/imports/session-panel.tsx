import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  commitIssues,
  commitSession,
  discardSession,
  type ImportDefinition,
} from "./api";
import { AddFileForm } from "./add-file-form";
import { FilePanel } from "./file-panel";
import { IssuesTable } from "./import-views";
import { fileStatusTone, fileStatusWord, sessionCanCommit } from "./import-words";
import { importKeys, sessionQueryOptions } from "./queries";

export interface SessionPanelProps {
  sessionId: string | null;
  definitions: ImportDefinition[];
  onSessionStarted: (sessionId: string) => void;
}

export function SessionPanel({
  sessionId,
  definitions,
  onSessionStarted,
}: SessionPanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [discardOpen, setDiscardOpen] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitFailedIssues, setCommitFailedIssues] = useState<Parameters<
    typeof IssuesTable
  >[0]["issues"] | null>(null);

  const sessionQuery = useQuery(sessionQueryOptions(sessionId));
  const session = sessionQuery.data ?? null;
  const files = (session?.files ?? []).slice().sort((a, b) => a.position - b.position);
  const canCommit = session ? sessionCanCommit(files) : false;

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
    if (sessionId) {
      await queryClient.invalidateQueries({
        queryKey: importKeys.session(sessionId),
      });
    }
    await queryClient.invalidateQueries({ queryKey: ["imports", "batches"] });
  };

  const commitMutation = useMutation({
    mutationFn: (key: string) => commitSession(sessionId as string, key),
    onSuccess: async (result) => {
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
      <Panel aria-labelledby="import-session-title">
        <PanelHead
          id="import-session-title"
          title={t("imports.current-load-heading", "Current load")}
          meta={
            session ? (
              <StatusPill tone={fileStatusTone(session.status)}>
                {fileStatusWord(session.status)}
              </StatusPill>
            ) : undefined
          }
        />
        <PanelBody>
          <div className="imports-stack">
            {sessionQuery.isPending && sessionId ? (
              <p className="cell-sub" role="status">
                {t("imports.loading-load", "Loading load…")}
              </p>
            ) : sessionQuery.isError ? (
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  sessionQuery.error,
                  t("imports.load-failed", "The load could not be loaded."),
                )}
                <div className="imports-actions">
                  <Button onClick={() => void sessionQuery.refetch()}>
                    {t("common.action-retry", "Retry")}
                  </Button>
                </div>
              </div>
            ) : null}

            <AddFileForm
              definitions={definitions}
              sessionId={sessionId}
              onSessionStarted={onSessionStarted}
            />

            {session && files.length === 0 ? (
              <EmptyState
                title={t("imports.no-files-yet", "No files yet")}
              >
                <p>
                  {t(
                    "imports.no-files-yet-message",
                    "Add a CSV file above, then profile, map and validate it here.",
                  )}
                </p>
              </EmptyState>
            ) : null}

            {session && files.length > 0 ? (
              <ol className="imports-session-files">
                {files.map((file) => (
                  <li key={file.id}>
                    {t("imports.session-file-order", "File {position}: {name} · {status}", {
                      position: file.position + 1,
                      name: file.file_name,
                      status: fileStatusWord(file.status),
                    })}
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        </PanelBody>
        {session ? (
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
              onClick={() => commitMutation.mutate(crypto.randomUUID())}
            >
              <CheckCircle2 aria-hidden="true" data-icon="inline-start" />
              {commitMutation.isPending
                ? t("imports.committing", "Committing…")
                : t("imports.commit-load", "Commit load")}
            </Button>
          </PanelFoot>
        ) : null}
      </Panel>

      {commitError ? (
        <div className="error-state" role="alert">
          {commitError}
        </div>
      ) : null}
      {commitFailedIssues && commitFailedIssues.length > 0 ? (
        <Panel aria-labelledby="import-commit-issues-title">
          <PanelHead
            id="import-commit-issues-title"
            title={t("imports.commit-issues-heading", "Commit issues")}
          />
          <PanelBody>
            <IssuesTable issues={commitFailedIssues} />
          </PanelBody>
        </Panel>
      ) : null}

      {session
        ? files.map((file) => (
            <FilePanel
              key={`${file.id}-${file.revision}-${file.status}`}
              file={file}
              definition={definitions.find(
                (item) => item.key === file.definition_key,
              )}
            />
          ))
        : null}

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
