import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t, tx } from "@/lib/labels";
import type {
  JournalOut,
  RecurringJournalRunOut,
  ScheduledReversalOut,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate, formatMoneyGBP, sumDecimalStrings, todayISODate } from "./format";
import { JournalLineEditor } from "./journal-line-editor";
import {
  assessDraftLines,
  draftLinesFromTemplateLines,
  toTemplateLineInputs,
  type DraftJournalLine,
} from "./journal-line-helpers";
import { ReasonDialog } from "./reason-dialog";
import {
  accountsQueryOptions,
  cancelScheduledReversalAndInvalidate,
  postRecurringRunAndInvalidate,
  recurringRunsQueryOptions,
  scheduledReversalsQueryOptions,
  skipRecurringRunAndInvalidate,
  updateRecurringRunLinesAndInvalidate,
} from "./queries";

export interface WorkbenchPageProps {
  canEditLines: boolean;
  canPost: boolean;
  canSkip: boolean;
  canCancelReversal: boolean;
}

function isOverdue(run: RecurringJournalRunOut): boolean {
  if (run.status !== "SUGGESTED") {
    return false;
  }
  // Server flag wins; fall back to deriving from the due date.
  if (typeof run.is_overdue === "boolean") {
    return run.is_overdue;
  }
  return run.due_date.slice(0, 10) < todayISODate();
}

function runLabel(run: RecurringJournalRunOut): string {
  return run.recurring_name ?? t("ledger.recurring-journal", "Recurring journal");
}

type HistoryRow =
  | { kind: "RUN"; run: RecurringJournalRunOut }
  | { kind: "REVERSAL"; reversal: ScheduledReversalOut };

export function WorkbenchPage({
  canEditLines,
  canPost,
  canSkip,
  canCancelReversal,
}: WorkbenchPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [editingRun, setEditingRun] = useState<RecurringJournalRunOut | null>(
    null,
  );
  const [editLines, setEditLines] = useState<DraftJournalLine[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [pendingSkip, setPendingSkip] =
    useState<RecurringJournalRunOut | null>(null);
  const [skipError, setSkipError] = useState<string | null>(null);
  const [pendingCancel, setPendingCancel] =
    useState<ScheduledReversalOut | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastPosted, setLastPosted] = useState<{
    runLabel: string;
    journal: JournalOut;
  } | null>(null);

  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));
  const accounts = useMemo(
    () => accountsQuery.data?.data ?? [],
    [accountsQuery.data?.data],
  );
  const accountById = useMemo(
    () => new Map(accounts.map((row) => [row.id, row])),
    [accounts],
  );

  const suggestedQuery = useQuery(
    recurringRunsQueryOptions({ status: "SUGGESTED" }),
  );
  const postedRunsQuery = useQuery(
    recurringRunsQueryOptions({ status: "POSTED" }),
  );
  const skippedRunsQuery = useQuery(
    recurringRunsQueryOptions({ status: "SKIPPED" }),
  );
  const exceptionsQuery = useQuery(
    scheduledReversalsQueryOptions({ status: "EXCEPTION" }),
  );
  const scheduledReversalsQuery = useQuery(
    scheduledReversalsQueryOptions({ status: "SCHEDULED" }),
  );
  const postedReversalsQuery = useQuery(
    scheduledReversalsQueryOptions({ status: "POSTED" }),
  );
  const cancelledReversalsQuery = useQuery(
    scheduledReversalsQueryOptions({ status: "CANCELLED" }),
  );

  const suggestedRuns = suggestedQuery.data?.data ?? [];
  const exceptionReversals = exceptionsQuery.data?.data ?? [];
  const historyRows = useMemo<HistoryRow[]>(() => {
    const rows: HistoryRow[] = [
      ...(postedRunsQuery.data?.data ?? []).map(
        (run): HistoryRow => ({ kind: "RUN", run }),
      ),
      ...(skippedRunsQuery.data?.data ?? []).map(
        (run): HistoryRow => ({ kind: "RUN", run }),
      ),
      ...(scheduledReversalsQuery.data?.data ?? []).map(
        (reversal): HistoryRow => ({ kind: "REVERSAL", reversal }),
      ),
      ...(postedReversalsQuery.data?.data ?? []).map(
        (reversal): HistoryRow => ({ kind: "REVERSAL", reversal }),
      ),
      ...(cancelledReversalsQuery.data?.data ?? []).map(
        (reversal): HistoryRow => ({ kind: "REVERSAL", reversal }),
      ),
    ];
    const dueDate = (row: HistoryRow) =>
      row.kind === "RUN" ? row.run.due_date : row.reversal.due_date;
    return rows.sort((a, b) => dueDate(b).localeCompare(dueDate(a)));
  }, [
    cancelledReversalsQuery.data?.data,
    postedRunsQuery.data?.data,
    postedReversalsQuery.data?.data,
    scheduledReversalsQuery.data?.data,
    skippedRunsQuery.data?.data,
  ]);

  const editAssessment = assessDraftLines(editLines, accountById);

  const editRunLines = useMutation({
    mutationFn: (input: {
      run: RecurringJournalRunOut;
      lines: DraftJournalLine[];
    }) =>
      updateRecurringRunLinesAndInvalidate(
        queryClient,
        input.run.id,
        toTemplateLineInputs(input.lines),
      ),
    onSuccess: () => {
      showToast(t("ledger.suggested-lines-saved", "Suggested lines saved."));
      setEditingRun(null);
      setEditError(null);
    },
    onError: (error) => {
      setEditError(
        apiErrorMessage(error, t("ledger.the-suggested-lines-could-not-be-saved", "The suggested lines could not be saved.")),
      );
    },
  });

  const postRun = useMutation({
    mutationFn: (run: RecurringJournalRunOut) =>
      postRecurringRunAndInvalidate(queryClient, run.id),
    onSuccess: (journal, run) => {
      setLastPosted({ runLabel: runLabel(run), journal });
      showToast(
        journal.journal_number
          ? t(
            "ledger.journal-journal-number-posted",
            "Journal {journalNumber} posted.",
            { journalNumber: journal.journal_number },
          )
          : t("ledger.journal-posted", "Journal posted."),
      );
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, t("ledger.the-suggestion-could-not-be-posted", "The suggestion could not be posted.")),
      );
    },
  });

  const skipRun = useMutation({
    mutationFn: (input: { run: RecurringJournalRunOut; reason: string }) =>
      skipRecurringRunAndInvalidate(queryClient, input.run.id, input.reason),
    onSuccess: () => {
      showToast(t("ledger.run-skipped", "Run skipped."));
      setPendingSkip(null);
      setSkipError(null);
    },
    onError: (error) => {
      setSkipError(
        apiErrorMessage(error, t("ledger.the-run-could-not-be-skipped", "The run could not be skipped.")),
      );
    },
  });

  const cancelReversal = useMutation({
    mutationFn: (input: {
      reversal: ScheduledReversalOut;
      reason: string;
    }) =>
      cancelScheduledReversalAndInvalidate(
        queryClient,
        input.reversal.id,
        input.reason,
      ),
    onSuccess: () => {
      showToast(t("ledger.scheduled-reversal-cancelled", "Scheduled reversal cancelled."));
      setPendingCancel(null);
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(
          error,
          t(
            "ledger.the-scheduled-reversal-could-not-be-cancelled",
            "The scheduled reversal could not be cancelled.",
          ),
        ),
      );
    },
  });

  const openEditLines = (run: RecurringJournalRunOut) => {
    setActionError(null);
    setEditError(null);
    setEditLines(draftLinesFromTemplateLines(run.lines));
    setEditingRun(run);
  };

  const suggestedColumns: DataTableColumn<RecurringJournalRunOut>[] = [
    {
      key: "name",
      header: t("ledger.recurring-journal", "Recurring journal"),
      render: (row) => runLabel(row),
    },
    {
      key: "dueDate",
      header: t("common.due-date", "Due date"),
      render: (row) => formatDate(row.due_date),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <span className="row-flags">
          <StatusPill tone={isOverdue(row) ? "warning" : "default"}>
            {t("ledger.suggested", "Suggested")}
          </StatusPill>
          {isOverdue(row) ? (
            <StatusPill tone="warning">{t("common.overdue", "Overdue")}</StatusPill>
          ) : null}
        </span>
      ),
    },
    {
      key: "totalDebit",
      header: t("common.debit", "Debit"),
      numeric: true,
      render: (row) =>
        formatMoneyGBP(sumDecimalStrings(row.lines.map((line) => line.debit))),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          {canEditLines ? (
            <button
              type="button"
              className="row-action"
              onClick={() => openEditLines(row)}
            >
              {t("ledger.edit-lines", "Edit lines")}
            </button>
          ) : null}
          {canPost ? (
            <button
              type="button"
              className="row-action"
              disabled={postRun.isPending}
              onClick={() => {
                setActionError(null);
                postRun.mutate(row);
              }}
            >
              {t("ledger.action-post", "Post")}
            </button>
          ) : null}
          {canSkip ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setSkipError(null);
                setPendingSkip(row);
              }}
            >
              {t("ledger.action-skip", "Skip")}
            </button>
          ) : null}
          {!canEditLines && !canPost && !canSkip ? "—" : null}
        </span>
      ),
    },
  ];

  const exceptionColumns: DataTableColumn<ScheduledReversalOut>[] = [
    {
      key: "original",
      header: t("ledger.original-journal", "Original journal"),
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/journals/$journalId"
          params={{ journalId: row.original_journal_id }}
        >
          {row.original_journal_number ?? row.original_journal_id}
        </Link>
      ),
    },
    {
      key: "dueDate",
      header: t("common.due-date", "Due date"),
      render: (row) => formatDate(row.due_date),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: () => <StatusPill tone="danger">{t("ledger.exception", "Exception")}</StatusPill>,
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) =>
        canCancelReversal ? (
          <span className="row-actions">
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setCancelError(null);
                setPendingCancel(row);
              }}
            >
              {t("common.action-cancel", "Cancel")}
            </button>
          </span>
        ) : (
          "—"
        ),
    },
  ];

  const historyColumns: DataTableColumn<HistoryRow>[] = [
    {
      key: "kind",
      header: t("common.type", "Type"),
      render: (row) => (row.kind === "RUN" ? t("common.run", "Run") : t("ledger.reversal", "Reversal")),
    },
    {
      key: "name",
      header: t("ledger.item", "Item"),
      render: (row) =>
        row.kind === "RUN"
          ? runLabel(row.run)
          : (row.reversal.original_journal_number ?? t("ledger.original-journal", "Original journal")),
    },
    {
      key: "dueDate",
      header: t("common.due-date", "Due date"),
      render: (row) =>
        formatDate(row.kind === "RUN" ? row.run.due_date : row.reversal.due_date),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => {
        const status = row.kind === "RUN" ? row.run.status : row.reversal.status;
        if (status === "POSTED") {
          return (
            <StatusPill tone="success" done>
              {status}
            </StatusPill>
          );
        }
        if (status === "SCHEDULED") {
          return <StatusPill tone="default">{status}</StatusPill>;
        }
        if (status === "EXCEPTION") {
          return <StatusPill tone="danger">{status}</StatusPill>;
        }
        return <StatusPill tone="muted">{status}</StatusPill>;
      },
    },
    {
      key: "journal",
      header: t("common.journal", "Journal"),
      render: (row) => {
        if (row.kind === "RUN" && row.run.journal_entry_id) {
          return (
            <Link
              className="row-link"
              to="/finance/journals/$journalId"
              params={{ journalId: row.run.journal_entry_id }}
            >
              {row.run.journal_number ?? t("ledger.view-journal", "View journal")}
            </Link>
          );
        }
        if (row.kind === "REVERSAL" && row.reversal.posted_journal_id) {
          return (
            <Link
              className="row-link"
              to="/finance/journals/$journalId"
              params={{ journalId: row.reversal.posted_journal_id }}
            >
              {t("ledger.view-posted-journal", "View posted journal")}
            </Link>
          );
        }
        if (row.kind === "REVERSAL") {
          return (
            <Link
              className="row-link"
              to="/finance/journals/$journalId"
              params={{ journalId: row.reversal.original_journal_id }}
            >
              {row.reversal.original_journal_number ?? t("ledger.view-original", "View original")}
            </Link>
          );
        }
        if (row.kind === "RUN" && row.run.skip_reason) {
          return <span>{row.run.skip_reason}</span>;
        }
        return "—";
      },
    },
  ];

  const anyPending =
    suggestedQuery.isPending ||
    postedRunsQuery.isPending ||
    skippedRunsQuery.isPending ||
    exceptionsQuery.isPending ||
    scheduledReversalsQuery.isPending ||
    postedReversalsQuery.isPending ||
    cancelledReversalsQuery.isPending;

  const loadError =
    suggestedQuery.error ??
    postedRunsQuery.error ??
    skippedRunsQuery.error ??
    exceptionsQuery.error ??
    scheduledReversalsQuery.error ??
    postedReversalsQuery.error ??
    cancelledReversalsQuery.error;

  return (
    <>
      <PageHeader
        title={t("ledger.workbench", "Workbench")}
        subtitle={t(
          "ledger.due-suggestions-overdue-items-reversal-exceptions-posting",
          "Due suggestions · Overdue items · Reversal exceptions · Posting is the control",
        )}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.workbench", "Workbench") }]}
        actions={
          <Link className="btn" to="/finance/recurring">
            {t("ledger.recurring-schedules", "Recurring schedules")}
          </Link>
        }
      />
      {actionError ? (
        <div className="error-state" role="alert">
          {actionError}
        </div>
      ) : null}
      {lastPosted ? (
        <div className="error-state" role="status" data-testid="workbench-posted">
          {tx("ledger.posted-run-label-as-journal-number", "Posted {runLabel} as {journalNumber}", { runLabel: lastPosted.runLabel, journalNumber: <Link
            className="row-link"
            to="/finance/journals/$journalId"
            params={{ journalId: lastPosted.journal.id }}
          >
            {lastPosted.journal.journal_number ?? t("ledger.view-journal", "View journal")}
          </Link> })}
        </div>
      ) : null}

      {anyPending ? (
        <div className="empty-state">
          <strong>{t("ledger.loading-workbench", "Loading workbench")}</strong>
          {t(
            "ledger.reading-suggested-runs-and-scheduled-reversals",
            "Reading suggested runs and scheduled reversals.",
          )}
        </div>
      ) : loadError ? (
        <Panel aria-labelledby="workbench-error-title">
          <PanelHead title={t("ledger.workbench", "Workbench")} id="workbench-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(loadError, t("ledger.the-workbench-could-not-be-loaded", "The workbench could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void suggestedQuery.refetch();
                  void postedRunsQuery.refetch();
                  void exceptionsQuery.refetch();
                }}
              >
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(loadError) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : (
        <>
          <Panel aria-labelledby="workbench-due-title">
            <PanelHead
              title={t("ledger.due-overdue", "Due & overdue")}
              id="workbench-due-title"
              meta={t(
                "ledger.suggested-runs-suggested",
                "{suggestedRuns} suggested",
                { suggestedRuns: suggestedRuns.length },
              )}
            />
            <DataTable
              columns={suggestedColumns}
              rows={suggestedRuns}
              getRowKey={(row) => row.id}
              caption={t(
                "ledger.suggested-recurring-journal-runs-that-are-due",
                "Suggested recurring journal runs that are due, including overdue items carried forward.",
              )}
              emptyTitle={t("ledger.nothing-due", "Nothing due")}
              emptyMessage={t(
                "ledger.no-suggested-runs-are-waiting-due-schedules",
                "No suggested runs are waiting. Due schedules appear here as suggestions only.",
              )}
            />
          </Panel>

          <Panel aria-labelledby="workbench-exceptions-title">
            <PanelHead
              title={t("ledger.exceptions", "Exceptions")}
              id="workbench-exceptions-title"
              meta={t(
                "ledger.exception-reversals-exceptions",
                "{exceptionReversals} exceptions",
                { exceptionReversals: exceptionReversals.length },
              )}
            />
            <PanelBody>
              <p className="checks-note">
                {t(
                  "ledger.a-scheduled-reversal-due-in-a-closed",
                  "A scheduled reversal due in a closed period does not post. The original journal remains posted. Reopen the period so the reversal can post, or cancel the reversal with a reason.",
                )}
              </p>
            </PanelBody>
            <DataTable
              columns={exceptionColumns}
              rows={exceptionReversals}
              getRowKey={(row) => row.id}
              caption={t(
                "ledger.scheduled-reversals-that-could-not-post-because",
                "Scheduled reversals that could not post because their period is closed.",
              )}
              emptyTitle={t("ledger.no-exceptions", "No exceptions")}
              emptyMessage={t(
                "ledger.no-scheduled-reversal-is-blocked-by-a",
                "No scheduled reversal is blocked by a closed period.",
              )}
            />
          </Panel>

          <Panel aria-labelledby="workbench-history-title">
            <PanelHead
              title={t("ledger.history", "History")}
              id="workbench-history-title"
              meta={t("ledger.history-rows-records", "{historyRows} records", { historyRows: historyRows.length })}
            />
            <DataTable
              columns={historyColumns}
              rows={historyRows}
              getRowKey={(row) =>
                row.kind === "RUN" ? `run-${row.run.id}` : `rev-${row.reversal.id}`
              }
              caption={t(
                "ledger.posted-and-skipped-runs-plus-scheduled-posted",
                "Posted and skipped runs plus scheduled, posted and cancelled scheduled reversals.",
              )}
              emptyTitle={t("ledger.no-history", "No history")}
              emptyMessage={t(
                "ledger.no-runs-or-scheduled-reversals-have-been",
                "No runs or scheduled reversals have been recorded yet.",
              )}
            />
          </Panel>
        </>
      )}

      <EditRunLinesDialog
        open={editingRun !== null}
        runLabel={editingRun ? runLabel(editingRun) : ""}
        lines={editLines}
        onLinesChange={setEditLines}
        accounts={accounts}
        accountsLoading={accountsQuery.isPending}
        accountsError={accountsQuery.isError}
        canSave={editAssessment.canSubmit}
        busy={editRunLines.isPending}
        error={editError}
        onSave={() => {
          if (editingRun) {
            setEditError(null);
            editRunLines.mutate({ run: editingRun, lines: editLines });
          }
        }}
        onClose={() => {
          if (!editRunLines.isPending) {
            setEditingRun(null);
            setEditError(null);
          }
        }}
      />

      <ReasonDialog
        open={pendingSkip !== null}
        title={t("ledger.skip-run", "Skip run")}
        subject={
          pendingSkip
            ? t(
              "ledger.pending-skip-due-due-date-the-run-is-recorded",
              "{pendingSkip} due {dueDate}. The run is recorded as skipped and never posts.",
              { pendingSkip: runLabel(pendingSkip), dueDate: formatDate(pendingSkip.due_date) },
            )
            : undefined
        }
        confirmLabel={t("ledger.skip-run", "Skip run")}
        busy={skipRun.isPending}
        error={skipError}
        onConfirm={(reason) => {
          if (pendingSkip) {
            skipRun.mutate({ run: pendingSkip, reason });
          }
        }}
        onClose={() => {
          if (!skipRun.isPending) {
            setPendingSkip(null);
            setSkipError(null);
          }
        }}
      />

      <ReasonDialog
        open={pendingCancel !== null}
        title={t("ledger.cancel-scheduled-reversal", "Cancel scheduled reversal")}
        subject={
          pendingCancel
            ? t(
              "ledger.original-journal-original-journal-number-due-due-date-the-or",
              "Original journal {originalJournalNumber} due {dueDate}. The original journal remains posted.",
              { originalJournalNumber: pendingCancel.original_journal_number ?? pendingCancel.original_journal_id, dueDate: formatDate(pendingCancel.due_date) },
            )
            : undefined
        }
        note={t(
          "ledger.reopen-the-period-instead-if-the-reversal",
          "Reopen the period instead if the reversal should still post.",
        )}
        confirmLabel={t("ledger.cancel-reversal", "Cancel reversal")}
        busy={cancelReversal.isPending}
        error={cancelError}
        onConfirm={(reason) => {
          if (pendingCancel) {
            cancelReversal.mutate({ reversal: pendingCancel, reason });
          }
        }}
        onClose={() => {
          if (!cancelReversal.isPending) {
            setPendingCancel(null);
            setCancelError(null);
          }
        }}
      />
    </>
  );
}

interface EditRunLinesDialogProps {
  open: boolean;
  runLabel: string;
  lines: DraftJournalLine[];
  onLinesChange: (lines: DraftJournalLine[]) => void;
  accounts: Parameters<typeof JournalLineEditor>[0]["accounts"];
  accountsLoading?: boolean;
  accountsError?: boolean;
  canSave: boolean;
  busy?: boolean;
  error?: string | null;
  onSave: () => void;
  onClose: () => void;
}

function EditRunLinesDialog({
  open,
  onClose,
  ...props
}: EditRunLinesDialogProps) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <EditRunLinesBody {...props} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

function EditRunLinesBody({
  runLabel,
  lines,
  onLinesChange,
  accounts,
  accountsLoading = false,
  accountsError = false,
  canSave,
  busy = false,
  error,
  onSave,
  titleId,
  onClose,
}: Omit<EditRunLinesDialogProps, "open"> & { titleId: string }) {
  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("ledger.suggestion", "Suggestion")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("ledger.edit-lines", "Edit lines")}
          </h2>
          <p className="dialog-sub">
            {runLabel}{t(
              "ledger.edits-change-this-suggestion-only-not-the",
              ". Edits change this suggestion only, not the template or the schedule.",
            )}
          </p>
        </div>
        <IconButton label={t("ledger.close-edit-lines", "Close edit lines")} size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        <JournalLineEditor
          lines={lines}
          onChange={onLinesChange}
          accounts={accounts}
          accountsLoading={accountsLoading}
          accountsError={accountsError}
          idPrefix="run-line"
          disabled={busy}
          caption={t(
            "ledger.suggested-run-lines-with-account-description-debit",
            "Suggested run lines with account, description, debit, credit and dimensions.",
          )}
        />
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={busy || !canSave}
          onClick={onSave}
        >
          {busy ? t("common.action-saving", "Saving…") : t("ledger.save-lines", "Save lines")}
        </Button>
      </div>
    </>
  );
}
