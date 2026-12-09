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
      showToast("RECURRING JOURNAL DEACTIVATED.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          "THE RECURRING JOURNAL COULD NOT BE DEACTIVATED.",
        ),
      );
    },
  });

  const columns: DataTableColumn<RecurringJournalOut>[] = [
    {
      key: "name",
      header: "SCHEDULE",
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
      header: "FREQUENCY",
      render: (row) => row.frequency,
    },
    {
      key: "postingDay",
      header: "POSTING DAY",
      numeric: true,
      render: (row) => String(row.posting_day).padStart(2, "0"),
    },
    {
      key: "reversalDay",
      header: "REVERSAL DAY",
      numeric: true,
      render: (row) => String(row.reversal_day).padStart(2, "0"),
    },
    {
      key: "dates",
      header: "DATES",
      render: (row) => `${formatDate(row.start_date)} → ${formatDate(row.end_date)}`,
    },
    {
      key: "nextRun",
      header: "NEXT RUN",
      render: (row) => formatDate(row.next_run_date),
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
            to="/finance/recurring/$recurringId"
            params={{ recurringId: row.id }}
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
        title="RECURRING JOURNALS"
        subtitle="SUGGESTIONS ONLY · NEVER POSTED AUTOMATICALLY · NO APPROVAL STEP"
        breadcrumbs={[{ label: "FINANCE" }, { label: "RECURRING" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/recurring/new">
              [ NEW RECURRING ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="recurring-list-read-only">
              READ ONLY · accounting:recurring:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="recurring-title">
        <PanelHead
          title="RECURRING SCHEDULES"
          id="recurring-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING RECURRING JOURNALS</strong>
            READING THE RECURRING SCHEDULES.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE RECURRING LIST COULD NOT BE LOADED.",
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
            caption="Recurring journal schedules with frequency, posting and reversal days, dates, next run and active status."
            emptyTitle="NO RECURRING JOURNALS"
            emptyMessage="NO RECURRING SCHEDULES HAVE BEEN CREATED YET."
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE RECURRING JOURNAL"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.name}. NO NEW SUGGESTIONS ARE CREATED AFTER DEACTIVATION.`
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
