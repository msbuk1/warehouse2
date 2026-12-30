import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  addSessionFile,
  createSession,
  isTransactionalDefinition,
  type ImportDefinition,
  type ImportMode,
} from "./api";
import { importKeys } from "./queries";

const MODES: ImportMode[] = ["CREATE", "UPDATE", "UPSERT"];

function modeOption(mode: ImportMode): string {
  switch (mode) {
    case "CREATE":
      return t("imports.mode-create", "Create");
    case "UPDATE":
      return t("imports.mode-update", "Update");
    case "UPSERT":
      return t("imports.mode-upsert", "Create or update");
  }
}

export interface AddFileFormProps {
  definitions: ImportDefinition[];
  /** Existing session to add to, or null to start a new load. */
  sessionId: string | null;
  onSessionStarted?: (sessionId: string) => void;
}

export function AddFileForm({
  definitions,
  sessionId,
  onSessionStarted,
}: AddFileFormProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [definitionKey, setDefinitionKey] = useState("");
  const [mode, setMode] = useState<ImportMode>("CREATE");
  const [allOrNothing, setAllOrNothing] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);

  const effectiveDefinition =
    definitionKey || definitions[0]?.key || "";
  const selectedDefinition = definitions.find(
    (definition) => definition.key === effectiveDefinition,
  );
  const transactional = isTransactionalDefinition(selectedDefinition);
  const masterDefinitions = definitions.filter(
    (definition) => !isTransactionalDefinition(definition),
  );
  const transactionalDefinitions = definitions.filter(isTransactionalDefinition);

  const uploadMutation = useMutation({
    mutationFn: async (keySeed: string) => {
      let targetSessionId = sessionId;
      if (!targetSessionId) {
        const session = await createSession(crypto.randomUUID());
        targetSessionId = session.id;
      }
      for (const file of files) {
        await addSessionFile(targetSessionId, {
          definition: effectiveDefinition,
          mode: transactional ? "CREATE" : mode,
          file,
          idempotencyKey: `${keySeed}-${file.name}-${file.size}`,
          allOrNothing: transactional && allOrNothing,
        });
      }
      return targetSessionId;
    },
    onSuccess: async (startedId) => {
      setError(null);
      setFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      onSessionStarted?.(startedId);
      await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
      await queryClient.invalidateQueries({
        queryKey: importKeys.session(startedId),
      });
      showToast(
        sessionId
          ? t("imports.files-added", "Files added to the load.")
          : t("imports.load-started", "Load started."),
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
    effectiveDefinition.length > 0 &&
    files.length > 0 &&
    !uploadMutation.isPending;

  return (
    <form
      className="imports-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) uploadMutation.mutate(crypto.randomUUID());
      }}
    >
      <div className="form-grid">
        <Field
          label={t("imports.new-file-kind", "Kind of file")}
          htmlFor="import-new-definition"
        >
          <Select
            id="import-new-definition"
            value={effectiveDefinition}
            onChange={(event) => setDefinitionKey(event.target.value)}
          >
            {masterDefinitions.length > 0 ? (
              <optgroup label={t("imports.definitions-heading", "Master change")}>
                {masterDefinitions.map((definition) => (
                  <option key={definition.key} value={definition.key}>
                    {definition.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {transactionalDefinitions.length > 0 ? (
              <optgroup
                label={t("imports.definitions-transactional-heading", "Transactional")}
              >
                {transactionalDefinitions.map((definition) => (
                  <option key={definition.key} value={definition.key}>
                    {definition.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>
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
            id="import-new-files"
            type="file"
            accept=".csv,text/csv"
            multiple
            onChange={(event) => {
              setFiles(Array.from(event.target.files ?? []));
              setError(null);
            }}
          />
        </Field>
      </div>
      {files.length > 0 ? (
        <ol className="imports-file-list" aria-label={t("imports.chosen-files", "Chosen files")}>
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`}>
              {t("imports.chosen-file-position", "File {position}: {name}", {
                position: index + 1,
                name: file.name,
              })}
            </li>
          ))}
        </ol>
      ) : null}
      {transactional ? (
        <>
          <label className="imports-check">
            <input
              type="checkbox"
              checked={allOrNothing}
              aria-describedby="import-all-or-nothing-hint"
              onChange={(event) => setAllOrNothing(event.target.checked)}
            />
            <span>{t("imports.all-or-nothing", "All or nothing")}</span>
          </label>
          <p className="cell-sub" id="import-all-or-nothing-hint">
            {t(
              "imports.all-or-nothing-hint",
              "By default valid documents are committed and invalid ones are skipped. All or nothing rejects the whole file when any document is invalid.",
            )}
          </p>
        </>
      ) : (
        <>
          <div className="filter-field">
            <span className="mini-label" id="import-new-mode-label">
              {t("imports.new-file-mode", "Mode")}
            </span>
            <SegmentedControl
              label={t("imports.new-file-mode", "Mode")}
              options={MODES.map((value) => ({ value, label: modeOption(value) }))}
              value={mode}
              onChange={(value) => setMode(value as ImportMode)}
            />
          </div>
          <p className="cell-sub">
            {t(
              "imports.mode-hint",
              "Create fails when a record already exists. Update changes matching records. Some kinds of file only allow creating, and the server will say so.",
            )}
          </p>
        </>
      )}
      {error ? (
        <div className="error-state" role="alert">
          {error}
        </div>
      ) : null}
      <div className="imports-actions">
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
  );
}
