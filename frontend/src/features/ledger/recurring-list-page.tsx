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
import type { RecurringJournalOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate } from "./format";
import {
  deactivateRecurringJournalAndInvalidate,
  recurringJournalsQueryOptions,
} from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface RecurringListPageProps {
  canEdit: boolean;
}

export function RecurringListPage({ canEdit }: RecurringListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pendingDeactivate, setPendingDeactivate] =
    useState<RecurringJournalOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(recurringJournalsQueryOptions());

  const deactivate = useMutation({
    mutationFn: (schedule: RecurringJournalOut) =>
      deactivateRecurringJournalAndInvalidate(queryClient, schedule.id),
    onSuccess: () => {
      showToast("Recurring journal deactivated.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          "The recurring journal could not be deactivated.",
        ),
      );
    },
  });

  const columns: DataTableColumn<RecurringJournalOut>[] = [
    {
      key: "name",
      header: "Schedule",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/recurring/$recurringId"
          params={{ recurringId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "frequency",
      header: "Frequency",
      render: (row) => sentenceCase(row.frequency),
    },
    {
      key: "postingDay",
      header: "Posting day",
      numeric: true,
      render: (row) => String(row.posting_day).padStart(2, "0"),
    },
    {
      key: "reversalDay",
      header: "Reversal day",
      numeric: true,
      render: (row) => String(row.reversal_day).padStart(2, "0"),
    },
    {
      key: "dates",
      header: "Dates",
      render: (row) => `${formatDate(row.start_date)} → ${formatDate(row.end_date)}`,
    },
    {
      key: "nextRun",
      header: "Next run",
      render: (row) => formatDate(row.next_run_date),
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
            to="/finance/recurring/$recurringId"
            params={{ recurringId: row.id }}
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
        title="Recurring journals"
        subtitle="Suggestions only · Never posted automatically · No approval step"
        breadcrumbs={[{ label: "Finance" }, { label: "Recurring" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/recurring/new">
              New recurring
            </Link>
          ) : (
            <span className="cell-sub" data-testid="recurring-list-read-only">
              Read only · accounting:recurring:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="recurring-title">
        <PanelHead
          title="Recurring schedules"
          id="recurring-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading recurring journals</strong>
            Reading the recurring schedules.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The recurring list could not be loaded.",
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
            caption="Recurring journal schedules with frequency, posting and reversal days, dates, next run and active status."
            emptyTitle="No recurring journals"
            emptyMessage="No recurring schedules have been created yet."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate recurring journal"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.name}. No new suggestions are created after deactivation.`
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
