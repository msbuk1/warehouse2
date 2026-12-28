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
      showToast("Template deactivated.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The template could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<JournalTemplateOut>[] = [
    {
      key: "name",
      header: "Template",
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
      header: "Description",
      render: (row) => row.description ?? "—",
    },
    {
      key: "lines",
      header: "Lines",
      numeric: true,
      render: (row) => String(row.lines.length).padStart(2, "0"),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/templates/$templateId"
            params={{ templateId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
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
              Deactivate
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Templates"
        subtitle="Reusable journal lines · No accounting effect · Deactivated, never deleted"
        breadcrumbs={[{ label: "Finance" }, { label: "Templates" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/templates/new">
              New template
            </Link>
          ) : (
            <span className="cell-sub" data-testid="template-list-read-only">
              Read only · accounting:template:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="templates-title">
        <PanelHead
          title="Journal templates"
          id="templates-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading templates</strong>
            Reading the journal templates.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The template list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Journal templates with name, description, line count and active status."
            emptyTitle="No templates"
            emptyMessage="No journal templates have been created yet."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate template"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.name}. The template is deactivated, not deleted, and stops appearing for new schedules.`
            : undefined
        }
        confirmLabel="Deactivate"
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
