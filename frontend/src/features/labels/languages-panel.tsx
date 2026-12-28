import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { DEFAULT_LANGUAGE, t } from "@/lib/labels";
import { addLanguage, setLanguageActive, type LanguageRecord } from "./api";
import { LANGUAGE_CHOICES } from "./languages";
import { labelKeys } from "./queries";

/** Add a language, or switch one off so that users can no longer choose it. */
export function LanguagesPanel({
  languages,
  onAdded,
}: {
  languages: LanguageRecord[];
  onAdded: (code: string) => void;
}) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const added = new Set(languages.map((language) => language.code));
  const available = LANGUAGE_CHOICES.filter((language) => !added.has(language.code));

  const add = useMutation({
    mutationFn: addLanguage,
    onSuccess: async (language) => {
      await queryClient.invalidateQueries({ queryKey: labelKeys.languages });
      setChoice("");
      showToast(t("labels.language-added", "{name} added.", { name: language.name }));
      onAdded(language.code);
    },
    onError: (problem) =>
      setError(
        apiErrorMessage(problem, t("labels.add-failed", "The language could not be added.")),
      ),
  });

  const toggle = useMutation({
    mutationFn: (language: LanguageRecord) => setLanguageActive(language, !language.is_active),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: labelKeys.languages }),
    onError: (problem) => {
      void queryClient.invalidateQueries({ queryKey: labelKeys.languages });
      setError(
        apiErrorMessage(problem, t("labels.change-failed", "The language could not be changed.")),
      );
    },
  });

  const columns: DataTableColumn<LanguageRecord>[] = [
    {
      key: "name",
      header: t("labels.language", "Language"),
      render: (row) => (
        <>
          {row.name}
          <span className="cell-sub">{row.code}</span>
        </>
      ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) =>
        row.is_active ? (
          <StatusPill tone="success">{t("labels.language-on", "On")}</StatusPill>
        ) : (
          <StatusPill tone="muted">{t("labels.language-off", "Off")}</StatusPill>
        ),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) =>
        row.code === DEFAULT_LANGUAGE ? (
          <span className="cell-sub">{t("labels.always-available", "Always available")}</span>
        ) : (
          <Button
            size="sm"
            disabled={toggle.isPending}
            aria-label={
              row.is_active
                ? t("labels.switch-off-name", "Switch off {name}", { name: row.name })
                : t("labels.switch-on-name", "Switch on {name}", { name: row.name })
            }
            onClick={() => {
              setError(null);
              toggle.mutate(row);
            }}
          >
            {row.is_active
              ? t("labels.switch-off", "Switch off")
              : t("labels.switch-on", "Switch on")}
          </Button>
        ),
    },
  ];

  return (
    <Panel aria-labelledby="languages-title">
      <PanelHead
        title={t("labels.languages", "Languages")}
        id="languages-title"
        meta={t("labels.users-choose-on-profile", "Users choose theirs on their User profile page")}
      />
      {error ? (
        <PanelBody>
          <div className="error-state" role="alert">
            {error}
          </div>
        </PanelBody>
      ) : null}
      <DataTable
        columns={columns}
        rows={languages}
        getRowKey={(row) => row.code}
        caption={t("labels.languages-caption", "Languages with their status.")}
      />
      <form
        className="filter-bar"
        onSubmit={(event) => {
          event.preventDefault();
          const language = available.find((item) => item.code === choice);
          if (!language) return;
          setError(null);
          add.mutate(language);
        }}
      >
        <label className="filter-field">
          <span>{t("labels.add-a-language", "Add a language")}</span>
          <Select value={choice} onChange={(event) => setChoice(event.target.value)}>
            <option value="">{t("labels.choose-a-language", "Choose a language")}</option>
            {available.map((language) => (
              <option key={language.code} value={language.code}>
                {language.name}
              </option>
            ))}
          </Select>
        </label>
        <div className="filter-actions">
          <Button type="submit" disabled={!choice || add.isPending}>
            {t("labels.add-language", "Add language")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
