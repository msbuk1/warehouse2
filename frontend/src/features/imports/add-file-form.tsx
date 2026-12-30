import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t, tn } from "@/lib/labels";

import {
  addSessionFile,
  createSession,
  isTransactionalDefinition,
  type ImportDefinition,
  type ImportMode,
  type LoadSessionFile,
} from "./api";
import { LoadFileRows } from "./file-rows";
import { Notice } from "./notice";
import { importKeys } from "./queries";
import { importModeWord } from "./import-words";

export interface AddFileFormProps {
  definitions: ImportDefinition[];
  definitionKey: string;
  mode: ImportMode;
  allOrNothing: boolean;
  /** Existing session to add to, or null to start a new load. */
  sessionId: string | null;
  /** Files already in the load, shown with their status. */
  files: LoadSessionFile[];
  onSessionStarted?: (sessionId: string) => void;
  onFilesUploaded?: (sessionId: string, fileIds: string[]) => void;
  onDiscardFile?: (file: LoadSessionFile) => void;
  discardBusy?: boolean;
}

export function AddFileForm({
  definitions,
  definitionKey,
  mode,
  allOrNothing,
  sessionId,
  files,
  onSessionStarted,
  onFilesUploaded,
  onDiscardFile,
  discardBusy = false,
}: AddFileFormProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [chosenFiles, setChosenFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);

  const selectedDefinition = definitions.find(
    (definition) => definition.key === definitionKey,
  );
  const transactional = isTransactionalDefinition(selectedDefinition);

  const uploadMutation = useMutation({
    mutationFn: async (keySeed: string) => {
      let targetSessionId = sessionId;
      if (!targetSessionId) {
        const session = await createSession(crypto.randomUUID());
        targetSessionId = session.id;
      }
      const uploaded: LoadSessionFile[] = [];
      for (const file of chosenFiles) {
        uploaded.push(
          await addSessionFile(targetSessionId, {
            definition: definitionKey,
            mode: transactional ? "CREATE" : mode,
            file,
            idempotencyKey: `${keySeed}-${file.name}-${file.size}`,
            allOrNothing: transactional && allOrNothing,
          }),
        );
      }
      return { sessionId: targetSessionId, uploaded };
    },
    onSuccess: async ({ sessionId: startedId, uploaded }) => {
      setError(null);
      setChosenFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      onSessionStarted?.(startedId);
      // The parent key refetches the session and its list once each.
      await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
      showToast(
        sessionId
          ? t("imports.files-added", "Files added to the load.")
          : t("imports.load-started", "Load started."),
      );
      onFilesUploaded?.(
        startedId,
        uploaded.map((file) => file.id),
      );
    },
    onError: (problem) =>
      setError(
        apiErrorMessage(
          problem,
          t("imports.upload-failed", "The files could not be uploaded."),
        ),
      ),
  });

  const canSubmit =
    selectedDefinition !== undefined &&
    chosenFiles.length > 0 &&
    !uploadMutation.isPending;

  const chooseFiles = (chosen: File[]) => {
    setChosenFiles(chosen);
    setError(null);
  };

  const moveFile = (index: number, direction: -1 | 1) => {
    setChosenFiles((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  return (
    <Panel aria-labelledby="import-upload-step-title">
      <PanelHead
        id="import-upload-step-title"
        title={t("imports.step-upload", "Upload")}
        meta={selectedDefinition?.label}
      />
      <PanelBody>
        <form
          className="imports-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) uploadMutation.mutate(crypto.randomUUID());
          }}
        >
          {selectedDefinition ? (
            <div className="imports-file-summary">
              <strong>{selectedDefinition.label}</strong>
              <span className="cell-sub">
                {transactional
                  ? t("imports.transactional-create-mode", "Transactional create")
                  : importModeWord(mode)}
                {transactional && allOrNothing
                  ? ` · ${t("imports.all-or-nothing", "All or nothing")}`
                  : ""}
              </span>
            </div>
          ) : (
            <Notice tone="info" title={t("imports.template-required-title", "Choose a template first")}>
              <p>
                {t(
                  "imports.template-required-upload",
                  "Go back to Template and choose a kind of file before uploading.",
                )}
              </p>
            </Notice>
          )}

          <div
            className="imports-dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              chooseFiles(Array.from(event.dataTransfer.files));
            }}
          >
            <Field
              label={t("imports.new-file-csv", "CSV files")}
              htmlFor="import-new-files"
              hint={t(
                "imports.new-file-hint",
                "One file for a single load, or several files for a migration set in dependency order.",
              )}
            >
              <input
                ref={fileInputRef}
                className="imports-native-file"
                id="import-new-files"
                name="files"
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={(event) => {
                  chooseFiles(Array.from(event.target.files ?? []));
                }}
              />
            </Field>
            <p className="cell-sub">
              {t(
                "imports.drop-files-hint",
                "Drop CSV files here or use the file picker. For a migration set, arrange the files in load order below.",
              )}
            </p>
          </div>

          {chosenFiles.length > 0 ? (
            <ol className="imports-file-list" aria-label={t("imports.chosen-files", "Chosen files")}>
              {chosenFiles.map((file, index) => (
                <li key={`${file.name}-${file.size}-${index}`}>
                  <span className="imports-file-position">
                    {t("imports.file-position", "File {position}", { position: index + 1 })}
                  </span>
                  <span className="imports-file-name">{file.name}</span>
                  <span className="imports-file-reorder">
                    <Button
                      size="sm"
                      disabled={index === 0 || uploadMutation.isPending}
                      aria-label={t("imports.move-file-up", "Move {name} up", { name: file.name })}
                      onClick={() => moveFile(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" data-icon="inline-start" />
                      {t("imports.action-up", "Up")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={index === chosenFiles.length - 1 || uploadMutation.isPending}
                      aria-label={t("imports.move-file-down", "Move {name} down", { name: file.name })}
                      onClick={() => moveFile(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" data-icon="inline-start" />
                      {t("imports.action-down", "Down")}
                    </Button>
                  </span>
                </li>
              ))}
            </ol>
          ) : null}

          <p className="cell-sub" aria-live="polite">
            {tn("imports.upload-selected-count", chosenFiles.length, {
              one: "{count} file selected",
              other: "{count} files selected",
            })}
          </p>
          {error ? (
            <Notice tone="danger" title={t("imports.upload-failed-title", "Upload failed")}>
              <p>{error}</p>
            </Notice>
          ) : null}
          <div className="imports-actions imports-actions-end">
            <Button type="submit" variant="primary" disabled={!canSubmit}>
              <Upload aria-hidden="true" data-icon="inline-start" />
              {uploadMutation.isPending
                ? t("imports.uploading", "Uploading…")
                : sessionId
                  ? t("imports.add-files", "Add files")
                  : t("imports.start-load", "Start load")}
            </Button>
          </div>
        </form>

        {files.length > 0 ? (
          <>
            <h3>{t("imports.load-files-heading", "Files in this load")}</h3>
            <LoadFileRows
              files={files}
              definitions={definitions}
              onDiscard={onDiscardFile}
              discardBusy={discardBusy}
            />
          </>
        ) : null}
      </PanelBody>
    </Panel>
  );
}
