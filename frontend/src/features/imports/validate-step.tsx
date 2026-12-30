import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t, tn } from "@/lib/labels";

import {
  validateSessionFile,
  type ImportDefinition,
  type LoadSessionFile,
} from "./api";
import { LoadFileRows } from "./file-rows";
import { Notice } from "./notice";
import { importKeys } from "./queries";
import { ValidationResult } from "./validation-result";

const RUNNING_STATUSES = new Set(["QUEUED", "RUNNING", "VALIDATING", "PENDING"]);

function fileIsRunning(file: LoadSessionFile): boolean {
  return (
    file.status === "VALIDATING" ||
    (file.job_status !== null &&
      file.job_status !== undefined &&
      RUNNING_STATUSES.has(file.job_status))
  );
}

interface ValidateFileBlockProps {
  file: LoadSessionFile;
  onlyPending: boolean;
  onGoToFix: () => void;
}

function ValidateFileBlock({ file, onlyPending, onGoToFix }: ValidateFileBlockProps) {
  const queryClient = useQueryClient();

  const validateMutation = useMutation({
    mutationFn: (key: string) => validateSessionFile(file.session_id, file.id, key),
    onSuccess: async () => {
      // The parent key refetches the session and its list once each.
      await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
    },
    onError: () => undefined,
  });

  const running = fileIsRunning(file);
  const pending = file.status === "UPLOADED" || file.status === "PROFILED";
  const progress = file.job_progress ?? 0;

  return (
    <li className="imports-validate-file">
      <h3>{file.file_name}</h3>
      {running ? (
        <div
          className="imports-progress-block"
          role="status"
          data-testid="import-file-job-progress"
        >
          <div
            className="imports-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            aria-label={t("imports.validation-progress-bar", "Validation progress")}
          >
            <span className="imports-progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <p className="cell-sub">
            {t("imports.validating-progress", "Validation is running. Progress {progress}%", {
              progress,
            })}
          </p>
        </div>
      ) : null}
      {validateMutation.isError ? (
        <Notice tone="danger" title={t("imports.validate-failed-title", "Validation failed")}>
          <p>
            {apiErrorMessage(
              validateMutation.error,
              t("imports.validate-failed", "The file could not be validated."),
            )}
          </p>
        </Notice>
      ) : null}
      {pending ? (
        <>
          <p className="cell-sub">
            {t(
              "imports.validate-file-hint",
              "Check the file against its definition. Nothing is written until you commit.",
            )}
          </p>
          <div className="imports-actions">
            <Button
              variant={onlyPending ? "primary" : "default"}
              disabled={validateMutation.isPending || running}
              onClick={() => validateMutation.mutate(crypto.randomUUID())}
            >
              <Play aria-hidden="true" data-icon="inline-start" />
              {validateMutation.isPending
                ? t("imports.validating", "Validating…")
                : t("imports.validate-file", "Validate")}
            </Button>
          </div>
        </>
      ) : null}
      {file.status === "VALIDATED" ? <ValidationResult file={file} /> : null}
      {file.status === "FAILED" ? (
        <>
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
            {file.warning_count > 0 ? (
              <p>
                {tn("imports.validation-failed-warnings", file.warning_count, {
                  one: "{count} warning can be reviewed before you commit.",
                  other: "{count} warnings can be reviewed before you commit.",
                })}
              </p>
            ) : null}
            <p>
              {t(
                "imports.validation-failed-hint",
                "Fix the issues in the Fix step, then validate again.",
              )}
            </p>
          </Notice>
          <div className="imports-actions">
            <Button onClick={onGoToFix}>
              {t("imports.review-issues", "Review the issues")}
            </Button>
          </div>
        </>
      ) : null}
    </li>
  );
}

export interface ValidateStepProps {
  definitions: ImportDefinition[];
  files: LoadSessionFile[];
  onDiscardFile?: (file: LoadSessionFile) => void;
  onGoToFix: () => void;
}

export function ValidateStep({
  definitions,
  files,
  onDiscardFile,
  onGoToFix,
}: ValidateStepProps) {
  const waiting = files.filter(
    (file) => file.status === "UPLOADED" || file.status === "PROFILED",
  );

  return (
    <Panel aria-labelledby="import-validate-step-title">
      <PanelHead
        id="import-validate-step-title"
        title={t("imports.step-validate", "Validate")}
      />
      <PanelBody>
        <div className="imports-stack">
          {files.length === 0 ? (
            <Notice tone="info" title={t("imports.no-files-yet", "No files yet")}>
              <p>
                {t(
                  "imports.no-files-yet-message",
                  "Add a CSV file in the Upload step, then validate it here.",
                )}
              </p>
            </Notice>
          ) : null}
          {waiting.length > 0 ? (
            <Notice
              tone="success"
              title={t("imports.files-uploaded-title", "Files uploaded")}
            >
              <p>
                {tn("imports.files-ready-to-validate", waiting.length, {
                  one: "{count} file is ready to validate.",
                  other: "{count} files are ready to validate.",
                })}
              </p>
            </Notice>
          ) : null}
          <LoadFileRows files={files} definitions={definitions} onDiscard={onDiscardFile} />
          <ol className="imports-validate-list">
            {files.map((file) => (
              <ValidateFileBlock
                key={file.id}
                file={file}
                onlyPending={waiting.length === 1}
                onGoToFix={onGoToFix}
              />
            ))}
          </ol>
        </div>
      </PanelBody>
    </Panel>
  );
}
