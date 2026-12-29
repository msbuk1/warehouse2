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
import { t } from "@/lib/labels";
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
      showToast(t("ledger.recurring-journal-deactivated", "Recurring journal deactivated."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          t(
            "ledger.the-recurring-journal-could-not-be-deactivated",
            "The recurring journal could not be deactivated.",
          ),
        ),
      );
    },
  });

  const columns: DataTableColumn<RecurringJournalOut>[] = [
    {
      key: "name",
      header: t("ledger.schedule", "Schedule"),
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
      header: t("ledger.frequency", "Frequency"),
      render: (row) => sentenceCase(row.frequency),
    },
    {
      key: "postingDay",
      header: t("ledger.posting-day", "Posting day"),
      numeric: true,
      render: (row) => String(row.posting_day).padStart(2, "0"),
    },
    {
      key: "reversalDay",
      header: t("ledger.reversal-day", "Reversal day"),
      numeric: true,
      render: (row) => String(row.reversal_day).padStart(2, "0"),
    },
    {
      key: "dates",
      header: t("ledger.dates", "Dates"),
      render: (row) => `${formatDate(row.start_date)} → ${formatDate(row.end_date)}`,
    },
    {
      key: "nextRun",
      header: t("ledger.next-run", "Next run"),
      render: (row) => formatDate(row.next_run_date),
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
            to="/finance/recurring/$recurringId"
            params={{ recurringId: row.id }}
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
        title={t("ledger.recurring-journals", "Recurring journals")}
        subtitle={t(
          "ledger.suggestions-only-never-posted-automatically-no-approval",
          "Suggestions only · Never posted automatically · No approval step",
        )}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.recurring", "Recurring") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/recurring/new">
              {t("ledger.new-recurring", "New recurring")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="recurring-list-read-only">
              {t(
                "ledger.read-only-accounting-recurring-edit-required",
                "Read only · accounting:recurring:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="recurring-title">
        <PanelHead
          title={t("ledger.recurring-schedules", "Recurring schedules")}
          id="recurring-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-recurring-journals", "Loading recurring journals")}</strong>
            {t("ledger.reading-the-recurring-schedules", "Reading the recurring schedules.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("ledger.the-recurring-list-could-not-be-loaded", "The recurring list could not be loaded."),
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
              "ledger.recurring-journal-schedules-with-frequency-posting-and",
              "Recurring journal schedules with frequency, posting and reversal days, dates, next run and active status.",
            )}
            emptyTitle={t("ledger.no-recurring-journals", "No recurring journals")}
            emptyMessage={t(
              "ledger.no-recurring-schedules-have-been-created-yet",
              "No recurring schedules have been created yet.",
            )}
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("ledger.deactivate-recurring-journal", "Deactivate recurring journal")}
        description={
          pendingDeactivate
            ? t("ledger.confirm-deactivate-schedule", "{name}. No new suggestions are created after deactivation.", { name: pendingDeactivate.name })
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
