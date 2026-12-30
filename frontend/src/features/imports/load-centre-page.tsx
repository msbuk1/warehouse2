import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  isTransactionalDefinition,
  templateUrl,
  type ImportDefinition,
} from "./api";
import { BatchHistory } from "./batch-history";
import { SessionPanel } from "./session-panel";
import { definitionsQueryOptions, sessionsQueryOptions } from "./queries";

interface DefinitionRow {
  definition: ImportDefinition;
}

export function LoadCentrePage() {
  const definitionsQuery = useQuery(definitionsQueryOptions());
  const sessionsQuery = useQuery(sessionsQueryOptions());
  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null);

  const definitions = definitionsQuery.data ?? [];
  const masterDefinitions = definitions.filter(
    (definition) => !isTransactionalDefinition(definition),
  );
  const transactionalDefinitions = definitions.filter(isTransactionalDefinition);
  const sessions = sessionsQuery.data ?? [];
  const labelByKey = new Map(definitions.map((item) => [item.key, item.label]));
  const effectiveSessionId =
    pickedSessionId ??
    (sessions.length > 0 ? (sessions[0]?.id ?? null) : null);

  const columns: DataTableColumn<DefinitionRow>[] = [
    {
      key: "definition",
      header: t("imports.definitions-kind", "Kind of file"),
      render: (row) => (
        <>
          {row.definition.label}
          <span className="cell-sub">{row.definition.key}</span>
        </>
      ),
    },
    {
      key: "columns",
      header: t("imports.definitions-columns", "Template columns"),
      render: (row) => (
        <>
          {t("imports.definitions-column-count", "{count} columns", {
            count: row.definition.columns.length,
          })}
          <span className="cell-sub">
            {t("imports.definitions-required-count", "{count} required", {
              count: row.definition.columns.filter((column) => column.required).length,
            })}
          </span>
          {row.definition.document_group_column ? (
            <span className="cell-sub">
              {t("imports.definitions-document-group", "Grouped by {column}", {
                column: row.definition.document_group_column,
              })}
            </span>
          ) : (
            <span className="cell-sub">
              {t("imports.definitions-natural-key", "Key: {columns}", {
                columns: row.definition.natural_key_columns.join(", "),
              })}
            </span>
          )}
        </>
      ),
    },
    {
      key: "depends",
      header: t("imports.definitions-depends", "Load after"),
      render: (row) =>
        row.definition.dependencies.length > 0
          ? row.definition.dependencies
              .map((key) => labelByKey.get(key) ?? key)
              .join(", ")
          : t("imports.definitions-no-dependencies", "Nothing"),
    },
    {
      key: "template",
      header: t("imports.definitions-template", "Template"),
      render: (row) => (
        <a
          className="btn btn-sm"
          href={templateUrl(row.definition.key)}
          download
          data-testid={`import-template-${row.definition.key}`}
        >
          <Download aria-hidden="true" data-icon="inline-start" />
          {t("imports.download-template", "Download template")}
        </a>
      ),
    },
  ];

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

      <Panel aria-labelledby="import-definitions-title">
        <PanelHead
          id="import-definitions-title"
          title={t("imports.definitions-heading", "Master change")}
          meta={t("imports.definitions-order-hint", "In dependency order")}
        />
        <PanelBody>
          <p className="cell-sub">
            {t(
              "imports.definitions-hint",
              "Each kind of file has a template generated from the same definition that checks it. Download a template, fill it in, then start a load below.",
            )}
          </p>
          {definitionsQuery.isPending ? (
            <p className="cell-sub" role="status">
              {t("imports.loading-definitions", "Loading kinds of file…")}
            </p>
          ) : definitionsQuery.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                definitionsQuery.error,
                t(
                  "imports.definitions-load-failed",
                  "The kinds of file could not be loaded.",
                ),
              )}
              <div className="imports-actions">
                <Button onClick={() => void definitionsQuery.refetch()}>
                  {t("common.action-retry", "Retry")}
                </Button>
              </div>
            </div>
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
            <DataTable
              columns={columns}
              rows={masterDefinitions.map((definition) => ({ definition }))}
              getRowKey={(row) => row.definition.key}
              caption={t(
                "imports.definitions-caption",
                "Loadable kinds of file in dependency order, with their templates.",
              )}
            />
          )}
        </PanelBody>
      </Panel>

      {transactionalDefinitions.length > 0 ? (
        <Panel aria-labelledby="import-transactional-definitions-title">
          <PanelHead
            id="import-transactional-definitions-title"
            title={t("imports.definitions-transactional-heading", "Transactional")}
          />
          <PanelBody>
            <DataTable
              columns={columns}
              rows={transactionalDefinitions.map((definition) => ({ definition }))}
              getRowKey={(row) => row.definition.key}
              caption={t(
                "imports.definitions-transactional-caption",
                "Transactional kinds of file, with their templates.",
              )}
            />
          </PanelBody>
        </Panel>
      ) : null}

      <Panel aria-labelledby="import-loads-title">
        <PanelHead
          id="import-loads-title"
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
          <div className="imports-stack">
            <p className="cell-sub">
              {t(
                "imports.your-loads-hint",
                "A load holds one file, or a set of files that load in dependency order. Only you can change your loads.",
              )}
            </p>
            {sessions.length > 0 ? (
              <Field
                label={t("imports.choose-load", "Choose a load")}
                htmlFor="import-session-pick"
              >
                <Select
                  id="import-session-pick"
                  value={effectiveSessionId ?? ""}
                  onChange={(event) => setPickedSessionId(event.target.value)}
                >
                  {sessions.map((session, index) => (
                    <option key={session.id} value={session.id}>
                      {t("imports.load-option", "Load {number} · {status}", {
                        number: index + 1,
                        status: session.status,
                      })}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
        </PanelBody>
      </Panel>

      <SessionPanel
        sessionId={effectiveSessionId}
        definitions={definitions}
        onSessionStarted={setPickedSessionId}
      />

      <BatchHistory definitions={definitions} />
    </>
  );
}
