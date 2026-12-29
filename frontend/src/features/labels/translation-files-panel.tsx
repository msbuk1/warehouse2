import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { DEFAULT_LANGUAGE, t, tn } from "@/lib/labels";
import {
  checkTranslations,
  downloadTranslations,
  importTranslations,
  type TranslationEntry,
  type TranslationImport,
  type TranslationScope,
} from "./api";
import { labelKeys } from "./queries";

type Outcome = TranslationEntry["outcome"];

const OUTCOMES: Record<Outcome, { tone: StatusPillTone; label: string }> = {
  added: { tone: "success", label: t("labels.outcome-new", "New") },
  updated: { tone: "success", label: t("labels.outcome-updated", "Updated") },
  replaced: { tone: "success", label: t("labels.outcome-replaced", "Replaces your text") },
  kept: { tone: "muted", label: t("labels.outcome-kept", "Your text kept") },
  unchanged: { tone: "muted", label: t("labels.outcome-same", "No change") },
  blank: { tone: "muted", label: t("labels.outcome-blank", "Blank") },
  unknown: { tone: "warning", label: t("labels.outcome-unknown", "Unknown label") },
  outdated: { tone: "warning", label: t("labels.outcome-outdated", "Old English") },
  invalid: { tone: "danger", label: t("labels.outcome-invalid", "Not usable") },
  duplicate: { tone: "warning", label: t("labels.outcome-duplicate", "Listed twice") },
};

const COLUMNS: DataTableColumn<TranslationEntry>[] = [
  {
    key: "label",
    header: t("labels.english-now", "English now"),
    className: "label-source",
    render: (row) => (
      <>
        {row.english}
        <span className="cell-sub">{row.key}</span>
      </>
    ),
  },
  {
    key: "text",
    header: t("labels.text-in-file", "Text in the file"),
    className: "label-source",
    render: (row) => (
      <>
        {row.text}
        {row.current_text !== null && row.current_text !== row.text ? (
          <span className="cell-sub">
            {t("labels.text-before", "Before: {text}", { text: row.current_text })}
          </span>
        ) : null}
      </>
    ),
  },
  {
    key: "outcome",
    header: t("labels.result", "Result"),
    className: "label-source",
    render: (row) => (
      <>
        <StatusPill tone={OUTCOMES[row.outcome].tone}>{OUTCOMES[row.outcome].label}</StatusPill>
        {row.reason ? <span className="cell-sub">{row.reason}</span> : null}
      </>
    ),
  },
];

/** Send labels to a translator and bring the finished file back (XLIFF 1.2). */
export function TranslationFilesPanel({
  language,
  languageName,
  onImported,
}: {
  language: string;
  languageName: string;
  onImported: () => void;
}) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<TranslationScope>("missing");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<TranslationImport | null>(null);
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = useMutation({
    mutationFn: () => downloadTranslations(language, scope),
    onError: (problem) =>
      setError(
        apiErrorMessage(problem, t("labels.export-failed", "The file could not be created.")),
      ),
  });

  const check = useMutation({
    mutationFn: (chosen: File) => checkTranslations(language, chosen),
    onSuccess: setResult,
    onError: (problem) =>
      setError(apiErrorMessage(problem, t("labels.check-failed", "The file could not be checked."))),
  });

  const save = useMutation({
    mutationFn: (chosen: File) => importTranslations(language, chosen, replace),
    onSuccess: async (saved) => {
      setResult(saved);
      onImported();
      await queryClient.invalidateQueries({ queryKey: labelKeys.lists });
      showToast(
        tn("labels.translations-saved", savedCount(saved, false), {
          one: "{count} translation saved.",
          other: "{count} translations saved.",
        }),
      );
    },
    onError: (problem) =>
      setError(
        apiErrorMessage(problem, t("labels.import-failed", "The translations could not be saved.")),
      ),
  });

  const choose = (chosen: File) => {
    setFile(chosen);
    setResult(null);
    setReplace(false);
    setError(null);
    check.mutate(chosen);
  };

  const ready = result && !result.is_saved ? savedCount(result, replace) : 0;

  return (
    <Panel aria-labelledby="translation-files-title">
      <PanelHead
        title={t("labels.translation-files", "Translation files")}
        id="translation-files-title"
        meta={language === DEFAULT_LANGUAGE ? undefined : languageName}
      />
      {language === DEFAULT_LANGUAGE ? (
        <PanelBody>
          <p className="field-hint">
            {t(
              "labels.choose-language-first",
              "Choose a language other than English above to send its labels to a translator.",
            )}
          </p>
        </PanelBody>
      ) : (
        <>
          <form
            className="filter-bar"
            onSubmit={(event) => {
              event.preventDefault();
              setError(null);
              download.mutate();
            }}
          >
            <label className="filter-field">
              <span>{t("labels.labels-to-send", "Labels to send")}</span>
              <Select
                value={scope}
                onChange={(event) => setScope(event.target.value as TranslationScope)}
              >
                <option value="missing">
                  {t("labels.scope-missing", "Not translated or out of date")}
                </option>
                <option value="all">{t("labels.all-labels", "All labels")}</option>
              </Select>
            </label>
            <div className="filter-actions">
              <Button type="submit" disabled={download.isPending}>
                {t("labels.export-file", "Export file")}
              </Button>
              <Button
                disabled={check.isPending || save.isPending}
                onClick={() => fileInput.current?.click()}
              >
                {t("labels.import-file", "Import file")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".xlf,.xliff"
                aria-label={t("labels.choose-translated-file", "Choose a translated file")}
                hidden
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = "";
                  if (chosen) choose(chosen);
                }}
              />
            </div>
          </form>
          <PanelBody className="stack">
            <p className="field-hint">
              {t(
                "labels.file-format",
                "Files are XLIFF 1.2, which translation agencies use. An imported file is checked first, and you see the result before anything is saved.",
              )}
            </p>
            {error ? (
              <div className="error-state" role="alert">
                {error}
              </div>
            ) : null}
            {check.isPending ? (
              <p role="status">{t("labels.checking-file", "Checking the file")}</p>
            ) : null}
            {result && file ? (
              <>
                <p role="status">
                  <strong>{file.name}</strong> <Summary result={result} />
                </p>
                {result.is_saved ? null : (
                  <>
                    {result.counts.kept ? (
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={replace}
                          onChange={(event) => setReplace(event.target.checked)}
                        />
                        {tn("labels.replace-own-text", result.counts.kept, {
                          one: "Also replace {count} label that already has your own text",
                          other: "Also replace {count} labels that already have your own text",
                        })}
                      </label>
                    ) : null}
                    <div className="form-actions">
                      <Button
                        variant="primary"
                        disabled={ready === 0 || save.isPending}
                        onClick={() => {
                          setError(null);
                          save.mutate(file);
                        }}
                      >
                        {save.isPending
                          ? t("common.action-saving", "Saving…")
                          : tn("labels.save-translations", ready, {
                              one: "Save {count} translation",
                              other: "Save {count} translations",
                            })}
                      </Button>
                      <Button disabled={save.isPending} onClick={() => setResult(null)}>
                        {t("common.action-cancel", "Cancel")}
                      </Button>
                    </div>
                  </>
                )}
              </>
            ) : null}
          </PanelBody>
          {result && result.entries.length > 0 ? (
            <DataTable
              columns={COLUMNS}
              rows={result.entries}
              getRowKey={(row) => `${row.outcome}:${row.key}:${row.text}`}
              caption={t(
                "labels.import-caption",
                "Labels in the file with their English, translation and result.",
              )}
            />
          ) : null}
          {result && result.entries_total > result.entries.length ? (
            <PanelBody>
              <p className="field-hint">
                {t("labels.first-entries", "Showing the first {shown} of {total}, problems first.", {
                  shown: result.entries.length,
                  total: result.entries_total,
                })}
              </p>
            </PanelBody>
          ) : null}
        </>
      )}
    </Panel>
  );
}

function savedCount({ counts }: TranslationImport, replace: boolean): number {
  const { added = 0, updated = 0, replaced = 0, kept = 0 } = counts;
  return added + updated + replaced + (replace ? kept : 0);
}

function Summary({ result }: { result: TranslationImport }) {
  const { invalid = 0, outdated = 0, duplicate = 0, unknown = 0 } = result.counts;
  const { kept = 0, unchanged = 0, blank = 0 } = result.counts;
  const values = {
    saved: savedCount(result, false),
    problems: invalid + outdated + duplicate + unknown,
    kept,
    unchanged,
    blank,
  };
  return result.is_saved
    ? t(
        "labels.import-done",
        "Saved: {saved}. Skipped with a problem: {problems}. Your text kept: {kept}. No change: {unchanged}. Blank: {blank}.",
        values,
      )
    : t(
        "labels.import-ready",
        "Ready to save: {saved}. Problems: {problems}. Already have your own text: {kept}. No change: {unchanged}. Blank: {blank}.",
        values,
      );
}
