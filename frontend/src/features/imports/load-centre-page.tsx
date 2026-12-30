import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  discardSessionFile,
  type ImportMode,
  type LoadSession,
  type LoadSessionFile,
} from "./api";
import { AddFileForm } from "./add-file-form";
import { BatchHistory } from "./batch-history";
import { CommitStep } from "./commit-step";
import { FixStep } from "./fix-step";
import { deriveLoadStep, liveFiles, type LoadStep } from "./load-flow";
import { LoadStepper } from "./load-stepper";
import { fileStatusWord } from "./import-words";
import { importKeys, sessionQueryOptions, sessionsQueryOptions, definitionsQueryOptions } from "./queries";
import { TemplateStep } from "./template-step";
import { ValidateStep } from "./validate-step";

interface StepOverride {
  step: LoadStep;
  sessionId: string | null;
}

export function LoadCentrePage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const definitionsQuery = useQuery(definitionsQueryOptions());
  const sessionsQuery = useQuery(sessionsQueryOptions());
  const definitions = definitionsQuery.data ?? [];
  const sessions = sessionsQuery.data ?? [];

  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null);
  const [startFresh, setStartFresh] = useState(false);
  const [override, setOverride] = useState<StepOverride | null>(null);
  const [definitionKey, setDefinitionKey] = useState("");
  const [mode, setMode] = useState<ImportMode>("CREATE");
  const [allOrNothing, setAllOrNothing] = useState(false);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [openBatchId, setOpenBatchId] = useState<string | null>(null);
  const [discardFile, setDiscardFile] = useState<LoadSessionFile | null>(null);
  const [discardError, setDiscardError] = useState<string | null>(null);

  const effectiveSessionId = startFresh
    ? null
    : (pickedSessionId ?? (sessions[0]?.id ?? null));
  const sessionQuery = useQuery(sessionQueryOptions(effectiveSessionId));
  const session: LoadSession | null = sessionQuery.data ?? null;
  const files = liveFiles(session);

  const derived = deriveLoadStep(session);
  const currentStep: LoadStep =
    override && override.sessionId === effectiveSessionId
      ? override.step
      : derived.step;
  const currentFileId = files.some((file) => file.id === selectedFileId)
    ? selectedFileId
    : derived.fileId;

  const setStep = (step: LoadStep) =>
    setOverride({ step, sessionId: effectiveSessionId });
  const clearStep = () => setOverride(null);

  const discardFileMutation = useMutation({
    mutationFn: (args: { file: LoadSessionFile; key: string }) =>
      discardSessionFile(args.file.session_id, args.file.id, args.key),
    onSuccess: async () => {
      setDiscardFile(null);
      setDiscardError(null);
      showToast(t("imports.file-discarded", "File discarded."));
      // The parent key refetches the session and its list once each.
      await queryClient.invalidateQueries({ queryKey: importKeys.sessions });
    },
    onError: (error) =>
      setDiscardError(
        apiErrorMessage(
          error,
          t("imports.file-discard-failed", "The file could not be discarded."),
        ),
      ),
  });

  const loadError = definitionsQuery.isError
    ? apiErrorMessage(
        definitionsQuery.error,
        t(
          "imports.definitions-load-failed",
          "The kinds of file could not be loaded.",
        ),
      )
    : null;

  return (
    <>
      <PageHeader
        title={t("imports.load-centre", "Data load")}
        subtitle={t(
          "imports.load-centre-subtitle",
          "Load and bulk-change master data from CSV files, with a dry run before anything is written.",
        )}
        breadcrumbs={[
          { label: t("common.system", "System") },
          { label: t("imports.load-centre", "Data load") },
        ]}
      />

      <LoadStepper current={currentStep} files={files} onNavigate={setStep} />

      {currentStep === "template" ? (
        <TemplateStep
          definitions={definitions}
          definitionKey={definitionKey}
          mode={mode}
          allOrNothing={allOrNothing}
          loading={definitionsQuery.isPending}
          loadError={loadError}
          onRetry={() => void definitionsQuery.refetch()}
          onDefinitionChange={(key) => {
            setDefinitionKey(key);
            setAllOrNothing(false);
          }}
          onModeChange={setMode}
          onAllOrNothingChange={setAllOrNothing}
          onContinue={() => setStep("upload")}
        />
      ) : null}

      {currentStep === "upload" ? (
        <AddFileForm
          definitions={definitions}
          definitionKey={definitionKey}
          mode={mode}
          allOrNothing={allOrNothing}
          sessionId={effectiveSessionId}
          files={files}
          onSessionStarted={(sessionId) => {
            setPickedSessionId(sessionId);
            setStartFresh(false);
            clearStep();
          }}
          onFilesUploaded={() => clearStep()}
          onDiscardFile={(file) => {
            setDiscardError(null);
            setDiscardFile(file);
          }}
        />
      ) : null}

      {currentStep === "validate" ? (
        <ValidateStep
          definitions={definitions}
          files={files}
          onDiscardFile={(file) => {
            setDiscardError(null);
            setDiscardFile(file);
          }}
          onGoToFix={() => setStep("fix")}
        />
      ) : null}

      {currentStep === "fix" ? (
        <FixStep
          definitions={definitions}
          files={files}
          fileId={currentFileId ?? ""}
          onSelectFile={setSelectedFileId}
          onContinueToCommit={() => setStep("commit")}
          onDiscardFile={(file) => {
            setDiscardError(null);
            setDiscardFile(file);
          }}
        />
      ) : null}

      {currentStep === "commit" ? (
        <CommitStep
          definitions={definitions}
          files={files}
          sessionId={effectiveSessionId}
          onViewBatch={(batchId) => setOpenBatchId(batchId)}
        />
      ) : null}

      {sessions.length > 0 ? (
        <Panel aria-labelledby="import-your-loads-title">
          <PanelHead
            id="import-your-loads-title"
            title={t("imports.your-loads-heading", "Your loads")}
            meta={
              sessions.length > 0
                ? t("imports.your-loads-count", "{count} loads", {
                    count: sessions.length,
                  })
                : undefined
            }
          />
          <PanelBody>
            <div className="imports-actions">
              <Field
                label={t("imports.choose-load", "Choose a load")}
                htmlFor="import-session-pick"
              >
                <Select
                  id="import-session-pick"
                  value={startFresh ? "" : (effectiveSessionId ?? "")}
                  onChange={(event) => {
                    const value = event.target.value;
                    setPickedSessionId(value || null);
                    setStartFresh(value === "");
                    clearStep();
                  }}
                >
                  <option value="">
                    {t("imports.new-load-option", "Start a new load")}
                  </option>
                  {sessions.map((sessionItem, index) => (
                    <option key={sessionItem.id} value={sessionItem.id}>
                      {t("imports.load-option", "Load {number} · {status}", {
                        number: index + 1,
                        status: fileStatusWord(sessionItem.status),
                      })}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                onClick={() => {
                  setStartFresh(true);
                  setPickedSessionId(null);
                  setDefinitionKey("");
                  setMode("CREATE");
                  setAllOrNothing(false);
                  setSelectedFileId(null);
                  clearStep();
                }}
              >
                <Plus aria-hidden="true" data-icon="inline-start" />
                {t("imports.start-new-load", "Start a new load")}
              </Button>
            </div>
          </PanelBody>
        </Panel>
      ) : null}

      <BatchHistory
        definitions={definitions}
        selectedBatchId={openBatchId}
        onSelectedBatchChange={setOpenBatchId}
      />

      <ConfirmDialog
        open={discardFile !== null}
        title={t("imports.discard-file-title", "Discard this file?")}
        description={t(
          "imports.discard-file-description",
          "The uploaded file and its mapping will be removed from this load. Committed files are not affected.",
        )}
        confirmLabel={t("imports.discard-file", "Discard file")}
        busy={discardFileMutation.isPending}
        busyLabel={t("imports.discarding-file", "Discarding…")}
        error={discardError}
        onConfirm={() => {
          if (discardFile) {
            discardFileMutation.mutate({
              file: discardFile,
              key: crypto.randomUUID(),
            });
          }
        }}
        onClose={() => setDiscardFile(null)}
      />
    </>
  );
}
