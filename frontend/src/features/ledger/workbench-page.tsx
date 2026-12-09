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
  return run.recurring_name ?? "RECURRING JOURNAL";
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
      showToast("SUGGESTED LINES SAVED.");
      setEditingRun(null);
      setEditError(null);
    },
    onError: (error) => {
      setEditError(
        apiErrorMessage(error, "THE SUGGESTED LINES COULD NOT BE SAVED."),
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
          ? `JOURNAL ${journal.journal_number} POSTED.`
          : "JOURNAL POSTED.",
      );
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "THE SUGGESTION COULD NOT BE POSTED."),
      );
    },
  });

  const skipRun = useMutation({
    mutationFn: (input: { run: RecurringJournalRunOut; reason: string }) =>
      skipRecurringRunAndInvalidate(queryClient, input.run.id, input.reason),
    onSuccess: () => {
      showToast("RUN SKIPPED.");
      setPendingSkip(null);
      setSkipError(null);
    },
    onError: (error) => {
      setSkipError(
        apiErrorMessage(error, "THE RUN COULD NOT BE SKIPPED."),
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
      showToast("SCHEDULED REVERSAL CANCELLED.");
      setPendingCancel(null);
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(
        apiErrorMessage(
          error,
          "THE SCHEDULED REVERSAL COULD NOT BE CANCELLED.",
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
      header: "RECURRING JOURNAL",
      render: (row) => runLabel(row),
    },
    {
      key: "dueDate",
      header: "DUE DATE",
      render: (row) => formatDate(row.due_date),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <span className="row-flags">
          <StatusPill tone={isOverdue(row) ? "warning" : "default"}>
            SUGGESTED
          </StatusPill>
          {isOverdue(row) ? (
            <StatusPill tone="warning">OVERDUE</StatusPill>
          ) : null}
        </span>
      ),
    },
    {
      key: "totalDebit",
      header: "DEBIT",
      numeric: true,
      render: (row) =>
        formatMoneyGBP(sumDecimalStrings(row.lines.map((line) => line.debit))),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          {canEditLines ? (
            <button
              type="button"
              className="row-action"
              onClick={() => openEditLines(row)}
            >
              [ EDIT LINES ]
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
              [ POST ]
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
              [ SKIP ]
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
      header: "ORIGINAL JOURNAL",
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
      header: "DUE DATE",
      render: (row) => formatDate(row.due_date),
    },
    {
      key: "status",
      header: "STATUS",
      render: () => <StatusPill tone="danger">EXCEPTION</StatusPill>,
    },
    {
      key: "actions",
      header: "ACTION",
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
              [ CANCEL ]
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
      header: "TYPE",
      render: (row) => (row.kind === "RUN" ? "RUN" : "REVERSAL"),
    },
    {
      key: "name",
      header: "ITEM",
      render: (row) =>
        row.kind === "RUN"
          ? runLabel(row.run)
          : (row.reversal.original_journal_number ?? "ORIGINAL JOURNAL"),
    },
    {
      key: "dueDate",
      header: "DUE DATE",
      render: (row) =>
        formatDate(row.kind === "RUN" ? row.run.due_date : row.reversal.due_date),
    },
    {
      key: "status",
      header: "STATUS",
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
      header: "JOURNAL",
      render: (row) => {
        if (row.kind === "RUN" && row.run.journal_entry_id) {
          return (
            <Link
              className="row-link"
              to="/finance/journals/$journalId"
              params={{ journalId: row.run.journal_entry_id }}
            >
              {row.run.journal_number ?? "VIEW JOURNAL"}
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
              VIEW POSTED JOURNAL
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
              {row.reversal.original_journal_number ?? "VIEW ORIGINAL"}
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
        title="WORKBENCH"
        subtitle="DUE SUGGESTIONS · OVERDUE ITEMS · REVERSAL EXCEPTIONS · POSTING IS THE CONTROL"
        breadcrumbs={[{ label: "FINANCE" }, { label: "WORKBENCH" }]}
        actions={
          <Link className="btn" to="/finance/recurring">
            [ RECURRING SCHEDULES ]
          </Link>
        }
      />
      {actionError ? (
        <div className="error-state" role="alert">
          [!] {actionError}
        </div>
      ) : null}
      {lastPosted ? (
        <div className="error-state" role="status" data-testid="workbench-posted">
          POSTED {lastPosted.runLabel} AS{" "}
          <Link
            className="row-link"
            to="/finance/journals/$journalId"
            params={{ journalId: lastPosted.journal.id }}
          >
            {lastPosted.journal.journal_number ?? "VIEW JOURNAL"}
          </Link>
        </div>
      ) : null}

      {anyPending ? (
        <div className="empty-state">
          <strong>LOADING WORKBENCH</strong>
          READING SUGGESTED RUNS AND SCHEDULED REVERSALS.
        </div>
      ) : loadError ? (
        <Panel aria-labelledby="workbench-error-title">
          <PanelHead title="WORKBENCH" id="workbench-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(loadError, "THE WORKBENCH COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void suggestedQuery.refetch();
                  void postedRunsQuery.refetch();
                  void exceptionsQuery.refetch();
                }}
              >
                [ RETRY ]
              </Button>
              {isUnauthenticated(loadError) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : (
        <>
          <Panel aria-labelledby="workbench-due-title">
            <PanelHead
              title="DUE & OVERDUE"
              id="workbench-due-title"
              meta={`${suggestedRuns.length} SUGGESTED`}
            />
            <DataTable
              columns={suggestedColumns}
              rows={suggestedRuns}
              getRowKey={(row) => row.id}
              caption="Suggested recurring journal runs that are due, including overdue items carried forward."
              emptyTitle="NOTHING DUE"
              emptyMessage="NO SUGGESTED RUNS ARE WAITING. DUE SCHEDULES APPEAR HERE AS SUGGESTIONS ONLY."
            />
          </Panel>

          <Panel aria-labelledby="workbench-exceptions-title">
            <PanelHead
              title="EXCEPTIONS"
              id="workbench-exceptions-title"
              meta={`${exceptionReversals.length} EXCEPTIONS`}
            />
            <PanelBody>
              <p className="checks-note">
                A SCHEDULED REVERSAL DUE IN A CLOSED PERIOD DOES NOT POST. THE
                ORIGINAL JOURNAL REMAINS POSTED. REOPEN THE PERIOD SO THE
                REVERSAL CAN POST, OR CANCEL THE REVERSAL WITH A REASON.
              </p>
            </PanelBody>
            <DataTable
              columns={exceptionColumns}
              rows={exceptionReversals}
              getRowKey={(row) => row.id}
              caption="Scheduled reversals that could not post because their period is closed."
              emptyTitle="NO EXCEPTIONS"
              emptyMessage="NO SCHEDULED REVERSAL IS BLOCKED BY A CLOSED PERIOD."
            />
          </Panel>

          <Panel aria-labelledby="workbench-history-title">
            <PanelHead
              title="HISTORY"
              id="workbench-history-title"
              meta={`${historyRows.length} RECORDS`}
            />
            <DataTable
              columns={historyColumns}
              rows={historyRows}
              getRowKey={(row) =>
                row.kind === "RUN" ? `run-${row.run.id}` : `rev-${row.reversal.id}`
              }
              caption="Posted and skipped runs plus scheduled, posted and cancelled scheduled reversals."
              emptyTitle="NO HISTORY"
              emptyMessage="NO RUNS OR SCHEDULED REVERSALS HAVE BEEN RECORDED YET."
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
        title="SKIP RUN"
        subject={
          pendingSkip
            ? `${runLabel(pendingSkip)} DUE ${formatDate(pendingSkip.due_date)}. THE RUN IS RECORDED AS SKIPPED AND NEVER POSTS.`
            : undefined
        }
        confirmLabel="[ SKIP RUN ]"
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
        title="CANCEL SCHEDULED REVERSAL"
        subject={
          pendingCancel
            ? `ORIGINAL JOURNAL ${pendingCancel.original_journal_number ?? pendingCancel.original_journal_id} DUE ${formatDate(pendingCancel.due_date)}. THE ORIGINAL JOURNAL REMAINS POSTED.`
            : undefined
        }
        note="REOPEN THE PERIOD INSTEAD IF THE REVERSAL SHOULD STILL POST."
        confirmLabel="[ CANCEL REVERSAL ]"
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
          <span className="dialog-eyebrow">SUGGESTION</span>
          <h2 id={titleId} className="dialog-title">
            EDIT LINES
          </h2>
          <p className="dialog-sub">
            {runLabel}. EDITS CHANGE THIS SUGGESTION ONLY, NOT THE TEMPLATE
            OR THE SCHEDULE.
          </p>
        </div>
        <IconButton label="Close edit lines" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            [!] {error}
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
          caption="Suggested run lines with account, description, debit, credit and dimensions."
        />
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="primary"
          disabled={busy || !canSave}
          onClick={onSave}
        >
          {busy ? "[ SAVING ... ]" : "[ SAVE LINES ]"}
        </Button>
      </div>
    </>
  );
}
