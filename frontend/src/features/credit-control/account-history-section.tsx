import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatTimestamp } from "@/features/inventory/format";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import {
  formatMoneyGBP,
  isPositiveDecimal,
  normalizeMoney2dp,
} from "@/features/ledger/format";
import {
  breakPromise,
  cancelPromise,
  createPromise,
  type AccountHistoryEntryOut,
  type PromiseOut,
} from "./api";
import { promiseStatusTone } from "./constants";
import { apiErrorMessage } from "./errors";
import { accountHistoryQueryOptions, promisesQueryOptions } from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface AccountHistorySectionProps {
  customerId: string;
  canView: boolean;
  canManage: boolean;
  historyOrdinal?: string;
  promisesOrdinal?: string;
}

const PAGE_SIZE = 10;

function historySummary(entry: AccountHistoryEntryOut): string {
  if (entry.title) return entry.title;
  switch (entry.kind) {
    case "statement":
      return `Statement V${entry.version ?? "?"} ${entry.period_from ?? ""} → ${entry.period_to ?? ""} · Closing ${entry.closing_balance ? formatMoneyGBP(entry.closing_balance) : "—"}`;
    case "reminder":
      return `Reminder · Step ${entry.step_days_overdue ?? "?"} days · Interval ${entry.interval_days ?? "?"} days`;
    case "dispute":
      return [entry.reason, entry.outcome ? `Outcome: ${entry.outcome}` : null]
        .filter(Boolean)
        .join(" · ");
    case "promise":
      return `Promised ${entry.promised_date ?? ""} · ${entry.amount ? formatMoneyGBP(entry.amount) : "—"}${entry.note ? ` · ${entry.note}` : ""}`;
    case "hold":
      return [entry.action, entry.actor].filter(Boolean).join(" · ");
    default:
      return entry.id;
  }
}

/**
 * Account history and promises-to-pay for the customer form (feature
 * 25). History merges statements, reminders, disputes, promises and
 * holds from the account-history endpoint; disputes themselves are
 * opened on the invoice, so this section shows promises plus history.
 * Rendered only when the caller holds sales:creditcontrol:view, so
 * the queries never fire without that scope.
 */
export function AccountHistorySection({
  customerId,
  canView,
  canManage,
  historyOrdinal = "09",
  promisesOrdinal = "10",
}: AccountHistorySectionProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const promiseTitleId = useId();

  const [typeFilter, setTypeFilter] = useState("");
  const [page, setPage] = useState(1);
  const historyQuery = useQuery({
    ...accountHistoryQueryOptions(customerId, {
      page,
      pageSize: PAGE_SIZE,
      types: typeFilter || undefined,
    }),
    enabled: canView && Boolean(customerId),
  });

  const promisesQuery = useQuery({
    ...promisesQueryOptions(customerId),
    enabled: canView && Boolean(customerId),
  });
  const promises = promisesQuery.data?.data ?? [];
  const activePromise = promises.find((p) => p.status === "ACTIVE");

  const invalidateCredit = () => {
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "promises", customerId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "account-history", customerId],
    });
  };

  // New promise dialog -------------------------------------------------------
  const [promiseOpen, setPromiseOpen] = useState(false);
  const [promisedDate, setPromisedDate] = useState("");
  const [promiseAmount, setPromiseAmount] = useState("");
  const [promiseNote, setPromiseNote] = useState("");
  const [promiseError, setPromiseError] = useState<string | null>(null);

  const createPromiseMutation = useMutation({
    mutationFn: () =>
      createPromise(customerId, {
        promised_date: promisedDate,
        amount: normalizeMoney2dp(promiseAmount.trim()),
        note: promiseNote.trim() || null,
      }),
    onSuccess: () => {
      showToast("Promise to pay recorded.");
      setPromiseOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setPromiseError(
        apiErrorMessage(error, "The promise could not be recorded."),
      ),
  });

  const submitPromise = () => {
    if (!promisedDate) {
      setPromiseError("Promised date is required.");
      return;
    }
    if (!isPositiveDecimal(promiseAmount.trim())) {
      setPromiseError("Amount must be greater than 0 with at most 2 decimals.");
      return;
    }
    setPromiseError(null);
    createPromiseMutation.mutate();
  };

  // Cancel / break active promise ----------------------------------------------
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancelMutation = useMutation({
    mutationFn: (reason: string) => {
      if (!activePromise) throw new Error("No active promise.");
      return cancelPromise(activePromise.id, reason);
    },
    onSuccess: () => {
      showToast("Promise cancelled.");
      setCancelOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setCancelError(
        apiErrorMessage(error, "The promise could not be cancelled."),
      ),
  });

  const [breakOpen, setBreakOpen] = useState(false);
  const [breakError, setBreakError] = useState<string | null>(null);
  const breakMutation = useMutation({
    mutationFn: () => {
      if (!activePromise) throw new Error("No active promise.");
      return breakPromise(activePromise.id, null);
    },
    onSuccess: () => {
      showToast("Promise marked broken. Reminders resume.");
      setBreakOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setBreakError(
        apiErrorMessage(error, "The promise could not be marked broken."),
      ),
  });

  if (!canView) {
    return null;
  }

  const historyColumns: DataTableColumn<AccountHistoryEntryOut>[] = [
    {
      key: "kind",
      header: "Kind",
      render: (row) => (
        <StatusPill tone="muted">{sentenceCase(row.kind)}</StatusPill>
      ),
    },
    {
      key: "when",
      header: "When",
      render: (row) => formatTimestamp(row.occurred_at),
    },
    {
      key: "summary",
      header: "Summary",
      render: (row) => historySummary(row),
    },
    {
      key: "status",
      header: "Status",
      render: (row) =>
        row.status ? (
          <StatusPill tone="default">{sentenceCase(row.status)}</StatusPill>
        ) : (
          "—"
        ),
    },
  ];

  const promiseColumns: DataTableColumn<PromiseOut>[] = [
    {
      key: "date",
      header: "Promised",
      render: (row) => row.promised_date,
    },
    {
      key: "amount",
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <span>
          <StatusPill tone={promiseStatusTone(row.status)} done={row.status === "FULFILLED"}>
            {sentenceCase(row.status)}
          </StatusPill>
          {row.is_overdue ? <StatusPill tone="danger">Overdue</StatusPill> : null}
        </span>
      ),
    },
    {
      key: "note",
      header: "Note",
      render: (row) => row.note ?? row.cancel_reason ?? row.broken_reason ?? "—",
    },
  ];

  return (
    <>
      <section className="form-section" aria-labelledby="customer-promises">
        <div className="form-section-head">
          <span className="ordinal">{promisesOrdinal}</span>
          <h2 id="customer-promises">Promises to pay</h2>
          <span className="panel-meta">Reminders suppressed while active</span>
        </div>
        <div className="panel-body">
          {promisesQuery.isPending ? (
            <div className="empty-state">
              <strong>Loading promises</strong>
            </div>
          ) : promisesQuery.isError ? (
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                promisesQuery.error,
                "The promises could not be loaded.",
              )}
            </div>
          ) : activePromise ? (
            <div data-testid="customer-active-promise">
              <dl>
                <div className="kv">
                  <dt>Promised</dt>
                  <dd>{activePromise.promised_date}</dd>
                </div>
                <div className="kv">
                  <dt>Amount</dt>
                  <dd>{formatMoneyGBP(activePromise.amount)}</dd>
                </div>
                <div className="kv">
                  <dt>Note</dt>
                  <dd>{activePromise.note ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>Status</dt>
                  <dd>
                    <StatusPill tone={promiseStatusTone(activePromise.status)}>
                      {sentenceCase(activePromise.status)}
                    </StatusPill>{" "}
                    {activePromise.is_overdue ? (
                      <StatusPill tone="danger">Overdue</StatusPill>
                    ) : null}
                  </dd>
                </div>
              </dl>
              {canManage ? (
                <div className="form-actions-inline">
                  <Button
                    data-testid="customer-promise-cancel-open"
                    onClick={() => {
                      setCancelError(null);
                      setCancelOpen(true);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    data-testid="customer-promise-break-open"
                    onClick={() => {
                      setBreakError(null);
                      setBreakOpen(true);
                    }}
                  >
                    Mark broken
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="empty-state" data-testid="customer-no-active-promise">
              <strong>No active promise</strong>
              No promise to pay is currently suppressing reminders.
            </div>
          )}

          {promises.length > 0 ? (
            <DataTable
              columns={promiseColumns}
              rows={promises}
              getRowKey={(row) => row.id}
              caption="Promises to pay for this customer with promised date, amount, status and note."
              emptyTitle="No promises"
              emptyMessage="No promises have been recorded."
            />
          ) : null}

          {canManage && !activePromise ? (
            <div className="form-actions">
              <Button
                variant="primary"
                data-testid="customer-promise-new-open"
                onClick={() => {
                  setPromisedDate("");
                  setPromiseAmount("");
                  setPromiseNote("");
                  setPromiseError(null);
                  setPromiseOpen(true);
                }}
              >
                New promise
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      <section className="form-section" aria-labelledby="customer-history">
        <div className="form-section-head">
          <span className="ordinal">{historyOrdinal}</span>
          <h2 id="customer-history">Account history</h2>
          <span className="panel-meta">Statements · Reminders · Disputes · Promises · Holds</span>
        </div>
        <div className="filter-bar" aria-label="Account history filter">
          <div className="filter-field">
            <label htmlFor="customer-history-type">Type</label>
            <Select
              id="customer-history-type"
              data-testid="customer-history-type"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All types</option>
              <option value="statement">Statement</option>
              <option value="reminder">Reminder</option>
              <option value="dispute">Dispute</option>
              <option value="promise">Promise</option>
              <option value="hold">Hold</option>
            </Select>
          </div>
        </div>
        {historyQuery.isPending ? (
          <div className="empty-state">
            <strong>Loading account history</strong>
          </div>
        ) : historyQuery.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                historyQuery.error,
                "The account history could not be loaded.",
              )}
            </div>
          </div>
        ) : (
          <>
            <DataTable
              columns={historyColumns}
              rows={historyQuery.data?.data ?? []}
              getRowKey={(row) => `${row.kind}-${row.id}-${row.occurred_at}`}
              caption="Merged account history with kind, timestamp, summary and status."
              emptyTitle="No history"
              emptyMessage="No account activity for the current filter."
            />
            {historyQuery.data ? (
              <Pagination
                page={historyQuery.data.pagination.page}
                pageSize={historyQuery.data.pagination.page_size}
                total={historyQuery.data.pagination.total}
                onPageChange={setPage}
                unit="Entries"
              />
            ) : null}
          </>
        )}
      </section>

      <Dialog
        open={promiseOpen}
        onClose={() => {
          if (!createPromiseMutation.isPending) setPromiseOpen(false);
        }}
        aria-labelledby={promiseTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">Promise to pay</span>
            <h2 id={promiseTitleId} className="dialog-title">
              New promise
            </h2>
            <p className="dialog-sub">
              Reminders are suppressed until the promised date.
            </p>
          </div>
          <IconButton
            label="Close new promise dialog"
            size="sm"
            onClick={() => {
              if (!createPromiseMutation.isPending) setPromiseOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {promiseError ? (
            <div className="error-state" role="alert" data-testid="customer-promise-error">
              {promiseError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="promise-date">Promised date *</label>
            <Input
              id="promise-date"
              data-testid="promise-date"
              type="date"
              value={promisedDate}
              disabled={createPromiseMutation.isPending}
              onChange={(e) => setPromisedDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="promise-amount">Amount (GBP) *</label>
            <Input
              id="promise-amount"
              data-testid="promise-amount"
              inputMode="decimal"
              autoComplete="off"
              value={promiseAmount}
              disabled={createPromiseMutation.isPending}
              onChange={(e) => setPromiseAmount(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="promise-note">Note</label>
            <Input
              id="promise-note"
              data-testid="promise-note"
              autoComplete="off"
              value={promiseNote}
              disabled={createPromiseMutation.isPending}
              onChange={(e) => setPromiseNote(e.target.value)}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setPromiseOpen(false)}
            disabled={createPromiseMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="customer-promise-submit"
            disabled={createPromiseMutation.isPending}
            onClick={submitPromise}
          >
            {createPromiseMutation.isPending
              ? "Saving…"
              : "Record promise"}
          </Button>
        </div>
      </Dialog>

      <ReasonDialog
        open={cancelOpen}
        title="Cancel promise"
        note="A reason is required and is recorded on the promise."
        confirmLabel="Cancel promise"
        busyLabel="Cancelling…"
        busy={cancelMutation.isPending}
        error={cancelError}
        onConfirm={(reason) => cancelMutation.mutate(reason)}
        onClose={() => {
          if (!cancelMutation.isPending) {
            setCancelOpen(false);
            setCancelError(null);
          }
        }}
      />

      <ConfirmDialog
        open={breakOpen}
        title="Mark promise broken"
        description="Marking the promise broken resumes reminder suggestions for this customer."
        confirmLabel="Mark broken"
        busyLabel="Working…"
        busy={breakMutation.isPending}
        error={breakError}
        onConfirm={() => breakMutation.mutate()}
        onClose={() => {
          if (!breakMutation.isPending) {
            setBreakOpen(false);
            setBreakError(null);
          }
        }}
      />
    </>
  );
}
