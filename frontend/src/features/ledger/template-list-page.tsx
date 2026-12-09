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
      showToast("TEMPLATE DEACTIVATED.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE TEMPLATE COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<JournalTemplateOut>[] = [
    {
      key: "name",
      header: "TEMPLATE",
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
      header: "DESCRIPTION",
      render: (row) => row.description ?? "—",
    },
    {
      key: "lines",
      header: "LINES",
      numeric: true,
      render: (row) => String(row.lines.length).padStart(2, "0"),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/templates/$templateId"
            params={{ templateId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DEACTIVATE ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="TEMPLATES"
        subtitle="REUSABLE JOURNAL LINES · NO ACCOUNTING EFFECT · DEACTIVATED, NEVER DELETED"
        breadcrumbs={[{ label: "FINANCE" }, { label: "TEMPLATES" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/templates/new">
              [ NEW TEMPLATE ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="template-list-read-only">
              READ ONLY · accounting:template:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="templates-title">
        <PanelHead
          title="JOURNAL TEMPLATES"
          id="templates-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING TEMPLATES</strong>
            READING THE JOURNAL TEMPLATES.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE TEMPLATE LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle="NO TEMPLATES"
            emptyMessage="NO JOURNAL TEMPLATES HAVE BEEN CREATED YET."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE TEMPLATE"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.name}. THE TEMPLATE IS DEACTIVATED, NOT DELETED, AND STOPS APPEARING FOR NEW SCHEDULES.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
