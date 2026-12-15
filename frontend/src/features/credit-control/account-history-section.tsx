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
      return `STATEMENT V${entry.version ?? "?"} ${entry.period_from ?? ""} → ${entry.period_to ?? ""} · CLOSING ${entry.closing_balance ? formatMoneyGBP(entry.closing_balance) : "—"}`;
    case "reminder":
      return `REMINDER · STEP ${entry.step_days_overdue ?? "?"} DAYS · INTERVAL ${entry.interval_days ?? "?"} DAYS`;
    case "dispute":
      return [entry.reason, entry.outcome ? `OUTCOME: ${entry.outcome}` : null]
        .filter(Boolean)
        .join(" · ");
    case "promise":
      return `PROMISED ${entry.promised_date ?? ""} · ${entry.amount ? formatMoneyGBP(entry.amount) : "—"}${entry.note ? ` · ${entry.note}` : ""}`;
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
      showToast("PROMISE TO PAY RECORDED.");
      setPromiseOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setPromiseError(
        apiErrorMessage(error, "THE PROMISE COULD NOT BE RECORDED."),
      ),
  });

  const submitPromise = () => {
    if (!promisedDate) {
      setPromiseError("PROMISED DATE IS REQUIRED.");
      return;
    }
    if (!isPositiveDecimal(promiseAmount.trim())) {
      setPromiseError("AMOUNT MUST BE GREATER THAN 0 WITH AT MOST 2 DECIMALS.");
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
      if (!activePromise) throw new Error("NO ACTIVE PROMISE.");
      return cancelPromise(activePromise.id, reason);
    },
    onSuccess: () => {
      showToast("PROMISE CANCELLED.");
      setCancelOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setCancelError(
        apiErrorMessage(error, "THE PROMISE COULD NOT BE CANCELLED."),
      ),
  });

  const [breakOpen, setBreakOpen] = useState(false);
  const [breakError, setBreakError] = useState<string | null>(null);
  const breakMutation = useMutation({
    mutationFn: () => {
      if (!activePromise) throw new Error("NO ACTIVE PROMISE.");
      return breakPromise(activePromise.id, null);
    },
    onSuccess: () => {
      showToast("PROMISE MARKED BROKEN. REMINDERS RESUME.");
      setBreakOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setBreakError(
        apiErrorMessage(error, "THE PROMISE COULD NOT BE MARKED BROKEN."),
      ),
  });

  if (!canView) {
    return null;
  }

  const historyColumns: DataTableColumn<AccountHistoryEntryOut>[] = [
    {
      key: "kind",
      header: "KIND",
      render: (row) => (
        <StatusPill tone="muted">{row.kind.toUpperCase()}</StatusPill>
      ),
    },
    {
      key: "when",
      header: "WHEN",
      render: (row) => formatTimestamp(row.occurred_at),
    },
    {
      key: "summary",
      header: "SUMMARY",
      render: (row) => historySummary(row),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) =>
        row.status ? (
          <StatusPill tone="default">{row.status}</StatusPill>
        ) : (
          "—"
        ),
    },
  ];

  const promiseColumns: DataTableColumn<PromiseOut>[] = [
    {
      key: "date",
      header: "PROMISED",
      render: (row) => row.promised_date,
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <span>
          <StatusPill tone={promiseStatusTone(row.status)} done={row.status === "FULFILLED"}>
            {row.status}
          </StatusPill>
          {row.is_overdue ? <StatusPill tone="danger">OVERDUE</StatusPill> : null}
        </span>
      ),
    },
    {
      key: "note",
      header: "NOTE",
      render: (row) => row.note ?? row.cancel_reason ?? row.broken_reason ?? "—",
    },
  ];

  return (
    <>
      <section className="form-section" aria-labelledby="customer-promises">
        <div className="form-section-head">
          <span className="ordinal">{promisesOrdinal}</span>
          <h2 id="customer-promises">PROMISES TO PAY</h2>
          <span className="panel-meta">REMINDERS SUPPRESSED WHILE ACTIVE</span>
        </div>
        <div className="panel-body">
          {promisesQuery.isPending ? (
            <div className="empty-state">
              <strong>LOADING PROMISES</strong>
            </div>
          ) : promisesQuery.isError ? (
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                promisesQuery.error,
                "THE PROMISES COULD NOT BE LOADED.",
              )}
            </div>
          ) : activePromise ? (
            <div data-testid="customer-active-promise">
              <dl>
                <div className="kv">
                  <dt>PROMISED</dt>
                  <dd>{activePromise.promised_date}</dd>
                </div>
                <div className="kv">
                  <dt>AMOUNT</dt>
                  <dd>{formatMoneyGBP(activePromise.amount)}</dd>
                </div>
                <div className="kv">
                  <dt>NOTE</dt>
                  <dd>{activePromise.note ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>
                    <StatusPill tone={promiseStatusTone(activePromise.status)}>
                      {activePromise.status}
                    </StatusPill>{" "}
                    {activePromise.is_overdue ? (
                      <StatusPill tone="danger">OVERDUE</StatusPill>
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
                    [ CANCEL ]
                  </Button>
                  <Button
                    data-testid="customer-promise-break-open"
                    onClick={() => {
                      setBreakError(null);
                      setBreakOpen(true);
                    }}
                  >
                    [ MARK BROKEN ]
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="empty-state" data-testid="customer-no-active-promise">
              <strong>NO ACTIVE PROMISE</strong>
              NO PROMISE TO PAY IS CURRENTLY SUPPRESSING REMINDERS.
            </div>
          )}

          {promises.length > 0 ? (
            <DataTable
              columns={promiseColumns}
              rows={promises}
              getRowKey={(row) => row.id}
              caption="Promises to pay for this customer with promised date, amount, status and note."
              emptyTitle="NO PROMISES"
              emptyMessage="NO PROMISES HAVE BEEN RECORDED."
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
                [ NEW PROMISE ]
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      <section className="form-section" aria-labelledby="customer-history">
        <div className="form-section-head">
          <span className="ordinal">{historyOrdinal}</span>
          <h2 id="customer-history">ACCOUNT HISTORY</h2>
          <span className="panel-meta">STATEMENTS · REMINDERS · DISPUTES · PROMISES · HOLDS</span>
        </div>
        <div className="filter-bar" aria-label="Account history filter">
          <div className="filter-field">
            <label htmlFor="customer-history-type">TYPE</label>
            <Select
              id="customer-history-type"
              data-testid="customer-history-type"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">ALL TYPES</option>
              <option value="statement">STATEMENT</option>
              <option value="reminder">REMINDER</option>
              <option value="dispute">DISPUTE</option>
              <option value="promise">PROMISE</option>
              <option value="hold">HOLD</option>
            </Select>
          </div>
        </div>
        {historyQuery.isPending ? (
          <div className="empty-state">
            <strong>LOADING ACCOUNT HISTORY</strong>
          </div>
        ) : historyQuery.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                historyQuery.error,
                "THE ACCOUNT HISTORY COULD NOT BE LOADED.",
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
              emptyTitle="NO HISTORY"
              emptyMessage="NO ACCOUNT ACTIVITY FOR THE CURRENT FILTER."
            />
            {historyQuery.data ? (
              <Pagination
                page={historyQuery.data.pagination.page}
                pageSize={historyQuery.data.pagination.page_size}
                total={historyQuery.data.pagination.total}
                onPageChange={setPage}
                unit="ENTRIES"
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
            <span className="dialog-eyebrow">PROMISE TO PAY</span>
            <h2 id={promiseTitleId} className="dialog-title">
              NEW PROMISE
            </h2>
            <p className="dialog-sub">
              REMINDERS ARE SUPPRESSED UNTIL THE PROMISED DATE.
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
              [!] {promiseError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="promise-date">PROMISED DATE *</label>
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
            <label htmlFor="promise-amount">AMOUNT (GBP) *</label>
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
            <label htmlFor="promise-note">NOTE</label>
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
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            data-testid="customer-promise-submit"
            disabled={createPromiseMutation.isPending}
            onClick={submitPromise}
          >
            {createPromiseMutation.isPending
              ? "[ SAVING ... ]"
              : "[ RECORD PROMISE ]"}
          </Button>
        </div>
      </Dialog>

      <ReasonDialog
        open={cancelOpen}
        title="CANCEL PROMISE"
        note="A REASON IS REQUIRED AND IS RECORDED ON THE PROMISE."
        confirmLabel="[ CANCEL PROMISE ]"
        busyLabel="[ CANCELLING ... ]"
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
        title="MARK PROMISE BROKEN"
        description="MARKING THE PROMISE BROKEN RESUMES REMINDER SUGGESTIONS FOR THIS CUSTOMER."
        confirmLabel="[ MARK BROKEN ]"
        busyLabel="[ WORKING ... ]"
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
