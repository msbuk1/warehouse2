import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { currentLanguage, DEFAULT_LANGUAGE, t, tn } from "@/lib/labels";
import {
  resetLabelText,
  saveLabelText,
  type LabelFilters,
  type LabelListParams,
  type LabelRecord,
  type LabelState,
} from "./api";
import { LanguagesPanel } from "./languages-panel";
import {
  labelFiltersQueryOptions,
  labelKeys,
  labelsQueryOptions,
  languagesQueryOptions,
} from "./queries";
import { TranslationFilesPanel } from "./translation-files-panel";

const PAGE_SIZE = 25;
/** Longer text gets a box that shows more than one line. */
const LONG_TEXT = 60;

/** What each type of label is called. A type that is not listed shows its code. */
const KIND_NAMES: Record<string, string> = {
  button: t("labels.kind-button", "Button"),
  column: t("labels.kind-column", "Column heading"),
  field: t("labels.kind-field", "Field name"),
  heading: t("labels.kind-heading", "Heading"),
  hint: t("labels.kind-hint", "Hint"),
  message: t("labels.kind-message", "Message"),
  status: t("labels.kind-status", "Status word"),
  text: t("labels.kind-text", "Other text"),
  tooltip: t("labels.kind-tooltip", "Tooltip"),
};

const GROUPS = [
  { group: "page", title: t("labels.group-page", "On the page itself") },
  { group: "panels", title: t("labels.group-panels", "In its panels and dialogs") },
  { group: "shared", title: t("labels.group-shared", "Shared labels") },
] as const;

/** Screens by area, in the order the server lists them. */
function screensByArea(screens: LabelFilters["screens"]) {
  const areas = new Map<string | null, LabelFilters["screens"]>();
  for (const screen of screens) {
    areas.set(screen.area, [...(areas.get(screen.area) ?? []), screen]);
  }
  return [...areas];
}

/** Where else a label shows, so that nobody changes other screens by accident. */
function ScreensNote({ label }: { label: LabelRecord }) {
  const others = label.screen_count - 1;
  if (label.group) {
    return others > 0 ? (
      <span className="cell-sub">
        {tn("labels.also-on-screens", others, {
          one: "A change also shows on {count} other screen",
          other: "A change also shows on {count} other screens",
        })}
      </span>
    ) : null;
  }
  if (label.screens.length === 0) return null;
  const screens = label.screens.join(", ");
  const more = label.screen_count - label.screens.length;
  return (
    <span className="cell-sub">
      {more > 0
        ? t("labels.used-on-and-more", "Used on: {screens} and {more} more", { screens, more })
        : t("labels.used-on", "Used on: {screens}", { screens })}
    </span>
  );
}

function LabelStatus({ label }: { label: LabelRecord }) {
  if (label.needs_review) {
    return <StatusPill tone="warning">{t("labels.needs-review", "Needs review")}</StatusPill>;
  }
  if (label.is_changed) {
    return <StatusPill tone="success">{t("labels.changed", "Changed")}</StatusPill>;
  }
  if (!label.is_translated) {
    return <StatusPill tone="muted">{t("labels.not-translated", "Not translated")}</StatusPill>;
  }
  return <StatusPill tone="muted">{t("labels.default", "Default")}</StatusPill>;
}

export function LabelsPage() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState<LabelListParams>({
    language: DEFAULT_LANGUAGE,
    state: "all",
    search: "",
    screen: "",
    area: "",
    kind: "",
    page: 1,
    pageSize: PAGE_SIZE,
  });
  // Text typed but not saved, kept while the user searches or changes page.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reloadToSee, setReloadToSee] = useState(false);

  const languages = useQuery(languagesQueryOptions());
  const choices = useQuery(labelFiltersQueryOptions());
  const query = useQuery({ ...labelsQueryOptions(filters), placeholderData: keepPreviousData });
  const { language } = filters;
  const languageName =
    languages.data?.find((item) => item.code === language)?.name ?? language;

  const filterBy = (change: Partial<LabelListParams>) =>
    setFilters((current) => ({ ...current, page: 1, ...change }));

  const draftKey = (label: LabelRecord) => `${language}:${label.key}`;
  const without = (record: Record<string, string>, key: string) => {
    const next = { ...record };
    delete next[key];
    return next;
  };

  const change = useMutation({
    mutationFn: ({ label, text }: { label: LabelRecord; text: string | null }) =>
      text === null ? resetLabelText(label, language) : saveLabelText(label, language, text),
    onSuccess: async (_saved, { label, text }) => {
      const key = draftKey(label);
      await queryClient.invalidateQueries({ queryKey: labelKeys.lists });
      setDrafts((current) => without(current, key));
      setErrors((current) => without(current, key));
      if (language === currentLanguage() || language === DEFAULT_LANGUAGE) setReloadToSee(true);
      showToast(
        text === null
          ? t("labels.label-reset", "Label reset to its default.")
          : t("labels.label-saved", "Label saved."),
      );
    },
    onError: (problem, { label }) =>
      setErrors((current) => ({
        ...current,
        [draftKey(label)]: apiErrorMessage(
          problem,
          t("labels.save-failed", "The label could not be saved."),
        ),
      })),
  });

  const columns: DataTableColumn<LabelRecord>[] = [
    {
      key: "label",
      header:
        language === DEFAULT_LANGUAGE
          ? t("labels.built-in-english", "Built-in English")
          : t("labels.english-now", "English now"),
      className: "label-source",
      render: (row) => (
        <>
          {language === DEFAULT_LANGUAGE ? row.built_in_english : row.english}
          <span className="cell-sub">{row.key}</span>
          <ScreensNote label={row} />
        </>
      ),
    },
    {
      key: "text",
      header: t("labels.text-in-language", "Text in {language}", { language: languageName }),
      className: "label-edit",
      render: (row) => {
        const key = draftKey(row);
        const value = drafts[key] ?? row.text;
        const error = errors[key];
        const props = {
          value,
          maxLength: row.max_length,
          lang: language,
          "aria-label": t("labels.text-for", "Text for {label}", { label: row.english }),
          "aria-invalid": error ? true : undefined,
          "aria-describedby": error ? `${key}-error` : undefined,
        };
        const onText = (text: string) =>
          setDrafts((current) => ({ ...current, [key]: text }));
        return (
          <>
            {row.english.length > LONG_TEXT || value.length > LONG_TEXT ? (
              <Textarea {...props} rows={3} onChange={(event) => onText(event.target.value)} />
            ) : (
              <Input {...props} onChange={(event) => onText(event.target.value)} />
            )}
            {row.placeholders.length > 0 ? (
              <span className="cell-sub">
                {t("labels.keep-placeholders", "Keep: {placeholders}", {
                  placeholders: row.placeholders.map((name) => `{${name}}`).join(" "),
                })}
              </span>
            ) : null}
            {error ? (
              <p className="field-error" id={`${key}-error`} role="alert">
                {error}
              </p>
            ) : null}
          </>
        );
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <>
          <LabelStatus label={row} />
          {row.updated_by ? <span className="cell-sub">{row.updated_by}</span> : null}
        </>
      ),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => {
        const draft = drafts[draftKey(row)];
        const edited = draft !== undefined && draft !== row.text;
        return (
          <div className="label-actions">
            <Button
              size="sm"
              variant={edited ? "primary" : "default"}
              // Saving unchanged text confirms a translation that needs review.
              disabled={change.isPending || !(edited || row.needs_review)}
              aria-label={t("labels.save-label", "Save {label}", { label: row.english })}
              onClick={() => change.mutate({ label: row, text: draft ?? row.text })}
            >
              {row.needs_review && !edited
                ? t("labels.still-correct", "Still correct")
                : t("common.action-save", "Save")}
            </Button>
            {row.is_changed ? (
              <Button
                size="sm"
                disabled={change.isPending}
                title={t("labels.default-is", "Default: {text}", { text: row.default_text })}
                onClick={() => change.mutate({ label: row, text: null })}
              >
                {t("labels.reset-to-default", "Reset to default")}
              </Button>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={t("labels.custom-labels", "Custom labels")}
        subtitle={t(
          "labels.subtitle",
          "Reword or translate any text on screen. Codes, exports and reports do not change.",
        )}
        breadcrumbs={[
          { label: t("common.system", "System") },
          { label: t("labels.custom-labels", "Custom labels") },
        ]}
      />
      {reloadToSee ? (
        <div className="bulk-bar" role="status">
          <span>{t("labels.reload-to-see", "Reload the page to see your changes.")}</span>
          <span className="filter-actions">
            <Button size="sm" onClick={() => window.location.reload()}>
              {t("labels.reload-now", "Reload now")}
            </Button>
          </span>
        </div>
      ) : null}
      <Panel aria-labelledby="labels-title">
        <PanelHead
          title={t("labels.labels", "Labels")}
          id="labels-title"
          meta={
            query.data
              ? t("labels.total-labels", "{total} labels", { total: query.data.pagination.total })
              : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            filterBy({ search: searchInput.trim() });
          }}
        >
          <label className="filter-field">
            <span>{t("labels.language", "Language")}</span>
            <Select
              value={language}
              onChange={(event) => filterBy({ language: event.target.value })}
            >
              {(languages.data ?? [{ code: DEFAULT_LANGUAGE, name: "English" }]).map((item) => (
                <option key={item.code} value={item.code}>
                  {item.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="filter-field">
            <span>{t("labels.screen", "Screen")}</span>
            <Select
              value={filters.screen}
              onChange={(event) => filterBy({ screen: event.target.value })}
            >
              <option value="">{t("labels.all-screens", "All screens")}</option>
              {screensByArea(choices.data?.screens ?? []).map(([area, screens]) => (
                <optgroup key={area ?? ""} label={area ?? t("labels.no-one-screen", "Not on one screen")}>
                  {screens.map((screen) => (
                    <option key={screen.id} value={screen.id}>
                      {screen.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </label>
          <label className="filter-field">
            <span>{t("labels.area", "Area")}</span>
            <Select
              value={filters.area}
              onChange={(event) => filterBy({ area: event.target.value })}
            >
              <option value="">{t("labels.all-areas", "All areas")}</option>
              {(choices.data?.areas ?? []).map((area) => (
                <option key={area.code} value={area.code}>
                  {area.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="filter-field">
            <span>{t("labels.type", "Type")}</span>
            <Select
              value={filters.kind}
              onChange={(event) => filterBy({ kind: event.target.value })}
            >
              <option value="">{t("labels.all-types", "All types")}</option>
              {(choices.data?.kinds ?? []).map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_NAMES[kind] ?? kind}
                </option>
              ))}
            </Select>
          </label>
          <label className="filter-field">
            <span>{t("labels.show", "Show")}</span>
            <Select
              value={filters.state}
              onChange={(event) => filterBy({ state: event.target.value as LabelState })}
            >
              <option value="all">{t("labels.all-labels", "All labels")}</option>
              <option value="changed">{t("labels.changed", "Changed")}</option>
              <option value="untranslated">{t("labels.not-translated", "Not translated")}</option>
              <option value="review">{t("labels.needs-review", "Needs review")}</option>
            </Select>
          </label>
          <label className="filter-field filter-search">
            <span>{t("common.search", "Search")}</span>
            <Input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("labels.search-hint", "Words on screen, or a label key")}
            />
          </label>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-search", "Search")}</Button>
          </div>
        </form>
        {choices.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                choices.error,
                t("labels.filters-failed", "The screens, areas and types could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void choices.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
            </div>
          </PanelBody>
        ) : null}
        {query.isPending ? (
          <div className="empty-state" role="status">
            <strong>{t("labels.loading-labels", "Loading labels")}</strong>
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("labels.load-failed", "The labels could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
            </div>
          </PanelBody>
        ) : query.data.data.some((row) => row.group) ? (
          GROUPS.map(({ group, title }) => {
            const rows = query.data.data.filter((row) => row.group === group);
            return rows.length > 0 ? (
              <section key={group} aria-labelledby={`labels-${group}`}>
                <h3 className="label-group" id={`labels-${group}`}>
                  {title}
                </h3>
                <DataTable
                  columns={columns}
                  rows={rows}
                  getRowKey={(row) => row.key}
                  caption={title}
                />
              </section>
            ) : null;
          })
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.key}
            caption={t("labels.caption", "Labels with their English, your text and status.")}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={(page) => setFilters((current) => ({ ...current, page }))}
              unit={t("labels.labels-unit", "labels")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <TranslationFilesPanel
        key={language}
        language={language}
        languageName={languageName}
        onImported={() => {
          setDrafts({});
          setErrors({});
          if (language === currentLanguage()) setReloadToSee(true);
        }}
      />
      {languages.data ? (
        <LanguagesPanel
          languages={languages.data}
          onAdded={(code) =>
            filterBy({ language: code, state: "untranslated", screen: "", area: "", kind: "" })
          }
        />
      ) : null}
    </>
  );
}
