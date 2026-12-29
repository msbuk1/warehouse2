import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import type { JournalTemplateOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  deactivateJournalTemplateAndInvalidate,
  journalTemplatesQueryOptions,
} from "./queries";

export interface TemplateListPageProps {
  canEdit: boolean;
}

export function TemplateListPage({ canEdit }: TemplateListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pendingDeactivate, setPendingDeactivate] =
    useState<JournalTemplateOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(journalTemplatesQueryOptions());

  const deactivate = useMutation({
    mutationFn: (template: JournalTemplateOut) =>
      deactivateJournalTemplateAndInvalidate(queryClient, template.id),
    onSuccess: () => {
      showToast(t("ledger.template-deactivated", "Template deactivated."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("ledger.the-template-could-not-be-deactivated", "The template could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<JournalTemplateOut>[] = [
    {
      key: "name",
      header: t("ledger.template", "Template"),
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/templates/$templateId"
          params={{ templateId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => row.description ?? "—",
    },
    {
      key: "lines",
      header: t("common.lines", "Lines"),
      numeric: true,
      render: (row) => String(row.lines.length).padStart(2, "0"),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/templates/$templateId"
            params={{ templateId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              {t("common.action-deactivate", "Deactivate")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("ledger.templates", "Templates")}
        subtitle={t(
          "ledger.reusable-journal-lines-no-accounting-effect-deactivated",
          "Reusable journal lines · No accounting effect · Deactivated, never deleted",
        )}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.templates", "Templates") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/templates/new">
              {t("common.new-template", "New template")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="template-list-read-only">
              {t(
                "ledger.read-only-accounting-template-edit-required",
                "Read only · accounting:template:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="templates-title">
        <PanelHead
          title={t("ledger.journal-templates", "Journal templates")}
          id="templates-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-templates-2", "Loading templates")}</strong>
            {t("ledger.reading-the-journal-templates", "Reading the journal templates.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("ledger.the-template-list-could-not-be-loaded", "The template list could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "ledger.journal-templates-with-name-description-line-count",
              "Journal templates with name, description, line count and active status.",
            )}
            emptyTitle={t("ledger.no-templates", "No templates")}
            emptyMessage={t(
              "ledger.no-journal-templates-have-been-created-yet",
              "No journal templates have been created yet.",
            )}
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("ledger.deactivate-template", "Deactivate template")}
        description={
          pendingDeactivate
            ? t("ledger.confirm-deactivate-template-in-list", "{name}. The template is deactivated, not deleted, and stops appearing for new schedules.", { name: pendingDeactivate.name })
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivate.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
