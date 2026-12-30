import { useState } from "react";
import { ArrowRight, Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { t, tn } from "@/lib/labels";

import {
  isTransactionalDefinition,
  templateUrl,
  type ImportColumn,
  type ImportDefinition,
  type ImportMode,
} from "./api";
import { Notice } from "./notice";
import { importModeWord } from "./import-words";

const COLUMN_PAGE_SIZE = 20;
const MODES: ImportMode[] = ["CREATE", "UPDATE", "UPSERT"];

function TemplateColumns({ definition }: { definition: ImportDefinition }) {
  const [page, setPage] = useState(1);
  const pageRows = definition.columns.slice(
    (page - 1) * COLUMN_PAGE_SIZE,
    page * COLUMN_PAGE_SIZE,
  );
  const columns: DataTableColumn<ImportColumn>[] = [
    {
      key: "name",
      header: t("imports.profile-column", "Source column"),
      render: (column) => column.name,
    },
    {
      key: "description",
      header: t("imports.column-description", "Description"),
      className: "imports-wrap-cell",
      render: (column) => column.description,
    },
    {
      key: "required",
      header: t("imports.column-requirement", "Requirement"),
      render: (column) =>
        column.required
          ? t("imports.column-required", "Required")
          : t("imports.column-optional", "Optional"),
    },
  ];

  return (
    <details className="imports-disclosure">
      <summary>
        {tn("imports.template-column-list", definition.columns.length, {
          one: "Template column ({count})",
          other: "Template columns ({count})",
        })}
      </summary>
      <div className="imports-disclosure-body">
        <DataTable
          columns={columns}
          rows={pageRows}
          getRowKey={(column) => column.name}
          caption={t(
            "imports.template-columns-caption",
            "Columns and guidance for the selected template.",
          )}
        />
        {definition.columns.length > COLUMN_PAGE_SIZE ? (
          <Pagination
            page={page}
            pageSize={COLUMN_PAGE_SIZE}
            total={definition.columns.length}
            onPageChange={setPage}
            unit={t("imports.template-columns-unit", "columns")}
          />
        ) : null}
      </div>
    </details>
  );
}

export interface TemplateStepProps {
  definitions: ImportDefinition[];
  definitionKey: string;
  mode: ImportMode;
  allOrNothing: boolean;
  loading: boolean;
  loadError: string | null;
  onRetry: () => void;
  onDefinitionChange: (definitionKey: string) => void;
  onModeChange: (mode: ImportMode) => void;
  onAllOrNothingChange: (allOrNothing: boolean) => void;
  onContinue: () => void;
}

export function TemplateStep({
  definitions,
  definitionKey,
  mode,
  allOrNothing,
  loading,
  loadError,
  onRetry,
  onDefinitionChange,
  onModeChange,
  onAllOrNothingChange,
  onContinue,
}: TemplateStepProps) {
  const selected = definitions.find((definition) => definition.key === definitionKey);
  const transactional = isTransactionalDefinition(selected);
  const masterDefinitions = definitions.filter(
    (definition) => !isTransactionalDefinition(definition),
  );
  const transactionalDefinitions = definitions.filter(isTransactionalDefinition);
  const labelByKey = new Map(definitions.map((definition) => [definition.key, definition.label]));
  const requiredCount = selected?.columns.filter((column) => column.required).length ?? 0;
  const dependencies = selected?.dependencies.map((key) => labelByKey.get(key) ?? key) ?? [];

  return (
    <Panel aria-labelledby="import-template-step-title">
      <PanelHead
        id="import-template-step-title"
        title={t("imports.step-template", "Template")}
        meta={selected?.label}
      />
      <PanelBody>
        <div className="imports-stack">
          <p className="cell-sub">
            {t(
              "imports.template-step-hint",
              "Choose one kind of file, then download its template. The template and the checks come from the same definition.",
            )}
          </p>
          {loading ? (
            <p className="cell-sub" role="status">
              {t("imports.loading-definitions", "Loading kinds of file…")}
            </p>
          ) : loadError ? (
            <Notice tone="danger" title={t("imports.definitions-load-failed-title", "Templates unavailable")}>
              <p>{loadError}</p>
              <div className="imports-actions">
                <Button onClick={onRetry}>{t("common.action-retry", "Retry")}</Button>
              </div>
            </Notice>
          ) : definitions.length === 0 ? (
            <EmptyState title={t("imports.no-definitions", "No kinds of file yet")}>
              <p>
                {t(
                  "imports.no-definitions-message",
                  "No loadable kinds of file are available to you right now.",
                )}
              </p>
            </EmptyState>
          ) : (
            <>
              <Field
                label={t("imports.new-file-kind", "Kind of file")}
                htmlFor="import-new-definition"
                required
              >
                <Select
                  id="import-new-definition"
                  name="definition"
                  autoComplete="off"
                  value={definitionKey}
                  onChange={(event) => onDefinitionChange(event.target.value)}
                >
                  <option value="">
                    {t("imports.choose-definition", "Select a kind of file…")}
                  </option>
                  {masterDefinitions.length > 0 ? (
                    <optgroup label={t("imports.definitions-master-optgroup", "Master change")}>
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

              {selected ? (
                <div className="imports-definition-guidance">
                  <div>
                    <h3>{selected.label}</h3>
                    <p className="cell-sub" translate="no">
                      {selected.key}
                    </p>
                  </div>
                  <div className="imports-definition-facts">
                    <span>
                      {tn("imports.template-column-count", selected.columns.length, {
                        one: "{count} column",
                        other: "{count} columns",
                      })}
                    </span>
                    <span>
                      {tn("imports.template-required-count", requiredCount, {
                        one: "{count} required",
                        other: "{count} required",
                      })}
                    </span>
                    <span>
                      {dependencies.length > 0
                        ? t("imports.template-load-after", "Load after {dependencies}", {
                            dependencies: dependencies.join(", "),
                          })
                        : t("imports.definitions-no-dependencies", "Nothing")}
                    </span>
                  </div>
                  {selected.document_group_column ? (
                    <p className="cell-sub">
                      {t("imports.definitions-document-group", "Grouped by {column}", {
                        column: selected.document_group_column,
                      })}
                    </p>
                  ) : (
                    <p className="cell-sub">
                      {t("imports.definitions-natural-key", "Key: {columns}", {
                        columns: selected.natural_key_columns.join(", "),
                      })}
                    </p>
                  )}
                </div>
              ) : null}

              {selected && !transactional ? (
                <div>
                  <div className="filter-field">
                    <span className="mini-label">
                      {t("imports.new-file-mode", "Mode")}
                    </span>
                    <SegmentedControl
                      label={t("imports.new-file-mode", "Mode")}
                      options={MODES.map((value) => ({
                        value,
                        label: importModeWord(value),
                      }))}
                      value={mode}
                      onChange={(value) => onModeChange(value as ImportMode)}
                    />
                  </div>
                  <p className="cell-sub">
                    {t(
                      "imports.mode-hint",
                      "Create fails when a record already exists. Update changes matching records. Some kinds of file only allow creating, and the server will say so.",
                    )}
                  </p>
                </div>
              ) : null}

              {selected && transactional ? (
                <div>
                  <label className="imports-check">
                    <input
                      type="checkbox"
                      checked={allOrNothing}
                      aria-describedby="import-all-or-nothing-hint"
                      onChange={(event) => onAllOrNothingChange(event.target.checked)}
                    />
                    <span>{t("imports.all-or-nothing", "All or nothing")}</span>
                  </label>
                  <p className="cell-sub" id="import-all-or-nothing-hint">
                    {t(
                      "imports.all-or-nothing-hint",
                      "By default valid documents are committed and invalid ones are skipped. All or nothing rejects the whole file when any document is invalid.",
                    )}
                  </p>
                </div>
              ) : null}

              {selected ? <TemplateColumns key={selected.key} definition={selected} /> : null}
            </>
          )}

          <div className="imports-actions imports-actions-split">
            <a
              className="btn"
              href={templateUrl(selected?.key ?? "")}
              aria-disabled={selected ? undefined : true}
              onClick={(event) => {
                if (!selected) event.preventDefault();
              }}
              data-testid={selected ? `import-template-${selected.key}` : undefined}
            >
              <Download aria-hidden="true" data-icon="inline-start" />
              {t("imports.download-template", "Download template")}
            </a>
            <Button variant="primary" disabled={!selected} onClick={onContinue}>
              {t("imports.continue-to-upload", "Continue to upload")}
              <ArrowRight aria-hidden="true" data-icon="inline-end" />
            </Button>
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}
