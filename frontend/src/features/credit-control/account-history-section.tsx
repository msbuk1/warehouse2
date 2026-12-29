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
import { t } from "@/lib/labels";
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
      return t(
        "credit-control.statement-v-version-period-from-period-to-closing-closing-ba",
        "Statement V{version} {periodFrom} → {periodTo} · Closing {closingBalance}",
        { version: entry.version ?? "?", periodFrom: entry.period_from ?? "", periodTo: entry.period_to ?? "", closingBalance: entry.closing_balance ? formatMoneyGBP(entry.closing_balance) : "—" },
      );
    case "reminder":
      return t(
        "credit-control.reminder-step-step-days-overdue-days-interval-interval-days",
        "Reminder · Step {stepDaysOverdue} days · Interval {intervalDays} days",
        { stepDaysOverdue: entry.step_days_overdue ?? "?", intervalDays: entry.interval_days ?? "?" },
      );
    case "dispute":
      return [entry.reason, entry.outcome ? t("credit-control.outcome-value", "Outcome: {outcome}", { outcome: entry.outcome }) : null]
        .filter(Boolean)
        .join(" · ");
    case "promise":
      return t(
        "credit-control.promised-promised-date-amount-note",
        "Promised {promisedDate} · {amount}{note}",
        { promisedDate: entry.promised_date ?? "", amount: entry.amount ? formatMoneyGBP(entry.amount) : "—", note: entry.note ? ` · ${entry.note}` : "" },
      );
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
      showToast(t("credit-control.promise-to-pay-recorded", "Promise to pay recorded."));
      setPromiseOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setPromiseError(
        apiErrorMessage(error, t("credit-control.the-promise-could-not-be-recorded", "The promise could not be recorded.")),
      ),
  });

  const submitPromise = () => {
    if (!promisedDate) {
      setPromiseError(t("credit-control.promised-date-is-required", "Promised date is required."));
      return;
    }
    if (!isPositiveDecimal(promiseAmount.trim())) {
      setPromiseError(t(
        "credit-control.amount-must-be-greater-than-0-with",
        "Amount must be greater than 0 with at most 2 decimals.",
      ));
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
      if (!activePromise) throw new Error(t("credit-control.no-active-promise", "No active promise."));
      return cancelPromise(activePromise.id, reason);
    },
    onSuccess: () => {
      showToast(t("credit-control.promise-cancelled", "Promise cancelled."));
      setCancelOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setCancelError(
        apiErrorMessage(error, t("credit-control.the-promise-could-not-be-cancelled", "The promise could not be cancelled.")),
      ),
  });

  const [breakOpen, setBreakOpen] = useState(false);
  const [breakError, setBreakError] = useState<string | null>(null);
  const breakMutation = useMutation({
    mutationFn: () => {
      if (!activePromise) throw new Error(t("credit-control.no-active-promise", "No active promise."));
      return breakPromise(activePromise.id, null);
    },
    onSuccess: () => {
      showToast(t(
        "credit-control.promise-marked-broken-reminders-resume",
        "Promise marked broken. Reminders resume.",
      ));
      setBreakOpen(false);
      invalidateCredit();
    },
    onError: (error) =>
      setBreakError(
        apiErrorMessage(error, t(
          "credit-control.the-promise-could-not-be-marked-broken",
          "The promise could not be marked broken.",
        )),
      ),
  });

  if (!canView) {
    return null;
  }

  const historyColumns: DataTableColumn<AccountHistoryEntryOut>[] = [
    {
      key: "kind",
      header: t("credit-control.kind", "Kind"),
      render: (row) => (
        <StatusPill tone="muted">{row.kind}</StatusPill>
      ),
    },
    {
      key: "when",
      header: t("credit-control.when", "When"),
      render: (row) => formatTimestamp(row.occurred_at),
    },
    {
      key: "summary",
      header: t("credit-control.summary", "Summary"),
      render: (row) => historySummary(row),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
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
      header: t("credit-control.promised", "Promised"),
      render: (row) => row.promised_date,
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <span>
          <StatusPill tone={promiseStatusTone(row.status)} done={row.status === "FULFILLED"}>
            {row.status}
          </StatusPill>
          {row.is_overdue ? <StatusPill tone="danger">{t("common.overdue", "Overdue")}</StatusPill> : null}
        </span>
      ),
    },
    {
      key: "note",
      header: t("common.note", "Note"),
      render: (row) => row.note ?? row.cancel_reason ?? row.broken_reason ?? "—",
    },
  ];

  return (
    <>
      <section className="form-section" aria-labelledby="customer-promises">
        <div className="form-section-head">
          <span className="ordinal">{promisesOrdinal}</span>
          <h2 id="customer-promises">{t("credit-control.promises-to-pay", "Promises to pay")}</h2>
          <span className="panel-meta">{t("credit-control.reminders-suppressed-while-active", "Reminders suppressed while active")}</span>
        </div>
        <div className="panel-body">
          {promisesQuery.isPending ? (
            <div className="empty-state">
              <strong>{t("credit-control.loading-promises", "Loading promises")}</strong>
            </div>
          ) : promisesQuery.isError ? (
            <div className="error-state" role="alert">
              {apiErrorMessage(
                promisesQuery.error,
                t("credit-control.the-promises-could-not-be-loaded", "The promises could not be loaded."),
              )}
            </div>
          ) : activePromise ? (
            <div data-testid="customer-active-promise">
              <dl>
                <div className="kv">
                  <dt>{t("credit-control.promised", "Promised")}</dt>
                  <dd>{activePromise.promised_date}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.amount", "Amount")}</dt>
                  <dd>{formatMoneyGBP(activePromise.amount)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.note", "Note")}</dt>
                  <dd>{activePromise.note ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>
                    <StatusPill tone={promiseStatusTone(activePromise.status)}>
                      {activePromise.status}
                    </StatusPill>{" "}
                    {activePromise.is_overdue ? (
                      <StatusPill tone="danger">{t("common.overdue", "Overdue")}</StatusPill>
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
                    {t("common.action-cancel", "Cancel")}
                  </Button>
                  <Button
                    data-testid="customer-promise-break-open"
                    onClick={() => {
                      setBreakError(null);
                      setBreakOpen(true);
                    }}
                  >
                    {t("credit-control.mark-broken", "Mark broken")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="empty-state" data-testid="customer-no-active-promise">
              <strong>{t("credit-control.no-active-promise-2", "No active promise")}</strong>
              {t(
                "credit-control.no-promise-to-pay-is-currently-suppressing",
                "No promise to pay is currently suppressing reminders.",
              )}
            </div>
          )}

          {promises.length > 0 ? (
            <DataTable
              columns={promiseColumns}
              rows={promises}
              getRowKey={(row) => row.id}
              caption={t(
                "credit-control.promises-to-pay-for-this-customer-with",
                "Promises to pay for this customer with promised date, amount, status and note.",
              )}
              emptyTitle={t("credit-control.no-promises", "No promises")}
              emptyMessage={t("credit-control.no-promises-have-been-recorded", "No promises have been recorded.")}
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
                {t("credit-control.new-promise", "New promise")}
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      <section className="form-section" aria-labelledby="customer-history">
        <div className="form-section-head">
          <span className="ordinal">{historyOrdinal}</span>
          <h2 id="customer-history">{t("credit-control.account-history", "Account history")}</h2>
          <span className="panel-meta">{t(
            "credit-control.statements-reminders-disputes-promises-holds",
            "Statements · Reminders · Disputes · Promises · Holds",
          )}</span>
        </div>
        <div className="filter-bar" aria-label={t("credit-control.account-history-filter", "Account history filter")}>
          <div className="filter-field">
            <label htmlFor="customer-history-type">{t("common.type", "Type")}</label>
            <Select
              id="customer-history-type"
              data-testid="customer-history-type"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t("credit-control.all-types", "All types")}</option>
              <option value="statement">{t("credit-control.statement", "Statement")}</option>
              <option value="reminder">{t("credit-control.reminder", "Reminder")}</option>
              <option value="dispute">{t("credit-control.dispute", "Dispute")}</option>
              <option value="promise">{t("credit-control.promise", "Promise")}</option>
              <option value="hold">{t("credit-control.hold", "Hold")}</option>
            </Select>
          </div>
        </div>
        {historyQuery.isPending ? (
          <div className="empty-state">
            <strong>{t("credit-control.loading-account-history", "Loading account history")}</strong>
          </div>
        ) : historyQuery.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                historyQuery.error,
                t(
                  "credit-control.the-account-history-could-not-be-loaded",
                  "The account history could not be loaded.",
                ),
              )}
            </div>
          </div>
        ) : (
          <>
            <DataTable
              columns={historyColumns}
              rows={historyQuery.data?.data ?? []}
              getRowKey={(row) => `${row.kind}-${row.id}-${row.occurred_at}`}
              caption={t(
                "credit-control.merged-account-history-with-kind-timestamp-summary",
                "Merged account history with kind, timestamp, summary and status.",
              )}
              emptyTitle={t("credit-control.no-history", "No history")}
              emptyMessage={t(
                "credit-control.no-account-activity-for-the-current-filter",
                "No account activity for the current filter.",
              )}
            />
            {historyQuery.data ? (
              <Pagination
                page={historyQuery.data.pagination.page}
                pageSize={historyQuery.data.pagination.page_size}
                total={historyQuery.data.pagination.total}
                onPageChange={setPage}
                unit={t("credit-control.entries", "entries")}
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
            <span className="dialog-eyebrow">{t("credit-control.promise-to-pay", "Promise to pay")}</span>
            <h2 id={promiseTitleId} className="dialog-title">
              {t("credit-control.new-promise", "New promise")}
            </h2>
            <p className="dialog-sub">
              {t(
                "credit-control.reminders-are-suppressed-until-the-promised-date",
                "Reminders are suppressed until the promised date.",
              )}
            </p>
          </div>
          <IconButton
            label={t("credit-control.close-new-promise-dialog", "Close new promise dialog")}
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
            <label htmlFor="promise-date">{t("credit-control.promised-date", "Promised date *")}</label>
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
            <label htmlFor="promise-amount">{t("credit-control.amount-gbp", "Amount (GBP) *")}</label>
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
            <label htmlFor="promise-note">{t("common.note", "Note")}</label>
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
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="customer-promise-submit"
            disabled={createPromiseMutation.isPending}
            onClick={submitPromise}
          >
            {createPromiseMutation.isPending
              ? t("common.action-saving", "Saving…")
              : t("credit-control.record-promise", "Record promise")}
          </Button>
        </div>
      </Dialog>

      <ReasonDialog
        open={cancelOpen}
        title={t("credit-control.cancel-promise", "Cancel promise")}
        note={t(
          "credit-control.a-reason-is-required-and-is-recorded",
          "A reason is required and is recorded on the promise.",
        )}
        confirmLabel={t("credit-control.cancel-promise", "Cancel promise")}
        busyLabel={t("common.action-cancelling", "Cancelling…")}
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
        title={t("credit-control.mark-promise-broken", "Mark promise broken")}
        description={t(
          "credit-control.marking-the-promise-broken-resumes-reminder-suggestions",
          "Marking the promise broken resumes reminder suggestions for this customer.",
        )}
        confirmLabel={t("credit-control.mark-broken", "Mark broken")}
        busyLabel={t("common.action-working", "Working…")}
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
