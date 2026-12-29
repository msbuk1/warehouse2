import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { KpiStrip } from "@/components/ui/kpi";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { accountsQueryOptions } from "@/features/ledger/queries";
import {
  formatDate,
  formatMoneyGBP,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import {
  createReconciliation,
  excludeBankTransaction,
  finaliseReconciliation,
  matchBankTransaction,
  postBankCharge,
  unexcludeBankTransaction,
  unmatchBankTransaction,
  type BankTransactionLineOut,
  type CandidateOut,
  type ReconciliationOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import {
  bankAccountsQueryOptions,
  bankTransactionsQueryOptions,
  candidatesQueryOptions,
  reconciliationQueryOptions,
  reconciliationsQueryOptions,
  suggestionsQueryOptions,
} from "./queries";
import {
  ExcludeDialog,
  PostChargeDialog,
  type PostChargeInput,
} from "./reconciliation-dialogs";
import { StatementImportDialog } from "./statement-import-dialog";
import { t } from "@/lib/labels";
import { plainCase } from "@/lib/wording";

export interface ReconciliationPageProps {
  canRun: boolean;
  canFinalise: boolean;
}

const CANDIDATE_PAGE_SIZE = 20;

type LineStateFilter = "" | "UNMATCHED" | "MATCHED" | "CHARGE" | "EXCLUDED";

function stateTone(state: string): StatusPillTone {
  if (state === "MATCHED") return "success";
  if (state === "CHARGE") return "warning";
  if (state === "EXCLUDED") return "muted";
  return "default";
}

function sessionTone(status: string): StatusPillTone {
  return status === "FINALISED" ? "success" : "default";
}

/**
 * Bank reconciliation (feature 13, R2R-36/37): open a session for a bank
 * account as at a date, match bank lines to posted journal lines from
 * exact/fuzzy suggestions or the manual pool, post bank charges, exclude
 * lines with a reason, and finalise to lock the session. Mutations send
 * If-Match against the session ETag and are disabled on finalised
 * sessions. No right-click menus; tables carry at most one inline action.
 */
export function ReconciliationPage({ canRun, canFinalise }: ReconciliationPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [bankAccountId, setBankAccountId] = useState("");
  const [asAtDate, setAsAtDate] = useState(() => todayISODate());
  const [sessionId, setSessionId] = useState("");
  const [selectedLineId, setSelectedLineId] = useState("");
  const [stateInput, setStateInput] = useState<LineStateFilter>("");
  const [appliedState, setAppliedState] = useState<LineStateFilter>("");
  const [browseAll, setBrowseAll] = useState(false);
  const [candidatePage, setCandidatePage] = useState(1);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [excludeOpen, setExcludeOpen] = useState(false);
  const [finaliseOpen, setFinaliseOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"unmatch" | "unexclude" | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const bankAccountsQuery = useQuery(bankAccountsQueryOptions({ pageSize: 100 }));
  const bankAccounts = bankAccountsQuery.data?.data ?? [];
  const selectedBank = bankAccounts.find((row) => row.id === bankAccountId);

  const sessionsQuery = useQuery({
    ...reconciliationsQueryOptions({
      bankAccountId: bankAccountId || undefined,
      pageSize: 20,
    }),
    enabled: Boolean(bankAccountId),
  });
  const sessions = sessionsQuery.data?.data ?? [];

  const detailQuery = useQuery({
    ...reconciliationQueryOptions(sessionId),
    enabled: Boolean(sessionId),
  });
  const session = detailQuery.data?.data;
  const sessionEtag =
    detailQuery.data?.etag ?? (session ? `"${session.version}"` : null);
  const isFinalised = session?.status === "FINALISED";
  const canMutate = canRun && Boolean(session) && !isFinalised;

  const unmatchedQuery = useQuery({
    ...bankTransactionsQueryOptions({
      bankAccountId: bankAccountId || undefined,
      state: "UNMATCHED",
      pageSize: 100,
    }),
    enabled: Boolean(bankAccountId) && !sessionId,
    retry: false,
  });

  const accountsQuery = useQuery({
    ...accountsQueryOptions({ pageSize: 100 }),
    enabled: chargeOpen,
    retry: false,
  });

  const lines = useMemo(() => session?.lines ?? [], [session?.lines]);
  const filteredLines = useMemo(
    () => (appliedState ? lines.filter((line) => line.state === appliedState) : lines),
    [lines, appliedState],
  );
  const selectedLine = lines.find((line) => line.id === selectedLineId) ?? null;

  const suggestionsQuery = useQuery({
    ...suggestionsQueryOptions(sessionId, selectedLineId),
    enabled: Boolean(
      sessionId &&
        selectedLineId &&
        selectedLine?.state === "UNMATCHED" &&
        !isFinalised,
    ),
    retry: false,
  });

  const candidatesQuery = useQuery({
    ...candidatesQueryOptions(sessionId, {
      bankTransactionId: selectedLineId || undefined,
      page: candidatePage,
      pageSize: CANDIDATE_PAGE_SIZE,
    }),
    enabled: Boolean(sessionId && browseAll && selectedLineId),
    retry: false,
  });

  const invalidateBanking = () => {
    void queryClient.invalidateQueries({ queryKey: ["banking"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger", "journals"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger", "journal"] });
  };

  const mutationError = (fallback: string) => (error: unknown) => {
    const message = apiErrorMessage(error, fallback);
    setActionError(message);
    setDialogError(message);
  };

  const createSession = useMutation({
    mutationFn: () =>
      createReconciliation({
        bank_account_id: bankAccountId,
        as_at_date: asAtDate,
      }),
    onSuccess: (created) => {
      setSessionId(created.data.id);
      setSelectedLineId("");
      setBrowseAll(false);
      setActionError(null);
      invalidateBanking();
      showToast(t("banking.reconciliation-session-opened", "Reconciliation session opened."));
    },
    onError: mutationError(t(
      "banking.the-reconciliation-session-could-not-be-opened",
      "The reconciliation session could not be opened.",
    )),
  });

  const matchMutation = useMutation({
    mutationFn: (candidate: CandidateOut) => {
      if (!sessionId || !selectedLineId) throw new Error(t("banking.no-line-selected", "No line selected."));
      return matchBankTransaction(
        sessionId,
        {
          bank_transaction_id: selectedLineId,
          journal_line_id: candidate.journal_line_id,
        },
        sessionEtag,
      );
    },
    onSuccess: (_result, candidate) => {
      setActionError(null);
      invalidateBanking();
      showToast(t(
        "banking.matched-to-journal-number",
        "Matched to {journalNumber}.",
        { journalNumber: candidate.journal_number ?? t("banking.journal-line", "journal line") },
      ));
    },
    onError: mutationError(t("banking.the-line-could-not-be-matched", "The line could not be matched.")),
  });

  const unmatchMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error(t("banking.no-line-selected", "No line selected."));
      return unmatchBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast(t("banking.match-removed", "Match removed."));
    },
    onError: mutationError(t("banking.the-match-could-not-be-removed", "The match could not be removed.")),
  });

  const unexcludeMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error(t("banking.no-line-selected", "No line selected."));
      return unexcludeBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast(t("banking.exclusion-cleared", "Exclusion cleared."));
    },
    onError: mutationError(t("banking.the-exclusion-could-not-be-cleared", "The exclusion could not be cleared.")),
  });

  const excludeMutation = useMutation({
    mutationFn: (reason: string) => {
      if (!sessionId || !selectedLineId) throw new Error(t("banking.no-line-selected", "No line selected."));
      return excludeBankTransaction(
        sessionId,
        { bank_transaction_id: selectedLineId, reason },
        sessionEtag,
      );
    },
    onSuccess: () => {
      setExcludeOpen(false);
      setDialogError(null);
      setActionError(null);
      invalidateBanking();
      showToast(t("banking.bank-line-excluded", "Bank line excluded."));
    },
    onError: mutationError(t("banking.the-bank-line-could-not-be-excluded", "The bank line could not be excluded.")),
  });

  const postChargeMutation = useMutation({
    mutationFn: (input: PostChargeInput) => {
      if (!sessionId || !selectedLineId) throw new Error(t("banking.no-line-selected", "No line selected."));
      return postBankCharge(sessionId, selectedLineId, input, sessionEtag);
    },
    onSuccess: (result) => {
      setChargeOpen(false);
      setDialogError(null);
      setActionError(null);
      invalidateBanking();
      showToast(
        t(
          "banking.charge-posted-journal-number",
          "Charge posted{journalNumber}.",
          { journalNumber: result.data.journal_number ? ` · ${result.data.journal_number}` : "" },
        ),
      );
    },
    onError: mutationError(t("banking.the-charge-journal-could-not-be-posted", "The charge journal could not be posted.")),
  });

  const finaliseMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error(t("banking.no-session-selected", "No session selected."));
      return finaliseReconciliation(sessionId, sessionEtag);
    },
    onSuccess: () => {
      setFinaliseOpen(false);
      setActionError(null);
      invalidateBanking();
      showToast(t("banking.reconciliation-finalised", "Reconciliation finalised."));
    },
    onError: mutationError(t(
      "banking.the-reconciliation-could-not-be-finalised",
      "The reconciliation could not be finalised.",
    )),
  });

  const selectSession = (nextId: string) => {
    setSessionId(nextId);
    setSelectedLineId("");
    setBrowseAll(false);
    setCandidatePage(1);
    setActionError(null);
    setDialogError(null);
    setChargeOpen(false);
    setExcludeOpen(false);
    setConfirmAction(null);
  };

  const selectBank = (nextId: string) => {
    setBankAccountId(nextId);
    selectSession("");
  };

  const selectLine = (line: BankTransactionLineOut) => {
    setSelectedLineId(line.id);
    setBrowseAll(false);
    setCandidatePage(1);
    setActionError(null);
  };

  // KPI computation (decimal strings only).
  const unmatchedLines = lines.filter((line) => line.state === "UNMATCHED");
  const matchedLines = lines.filter((line) => line.state === "MATCHED");
  const chargeLines = lines.filter((line) => line.state === "CHARGE");
  const excludedLines = lines.filter((line) => line.state === "EXCLUDED");
  const kpis = session
    ? [
        {
          index: "01",
          label: t("banking.unmatched", "Unmatched"),
          value: String(unmatchedLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(unmatchedLines.map((line) => line.amount)),
          ),
          tone: "warn" as const,
        },
        {
          index: "02",
          label: t("banking.matched", "Matched"),
          value: String(matchedLines.length),
          meta: isFinalised ? t("banking.final", "Final") : t("banking.in-session", "In session"),
          tone: "success" as const,
        },
        {
          index: "03",
          label: t("banking.charges-posted", "Charges posted"),
          value: String(chargeLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(chargeLines.map((line) => line.amount)),
          ),
          tone: "info" as const,
        },
        {
          index: "04",
          label: t("banking.excluded", "Excluded"),
          value: String(excludedLines.length),
          meta: t("banking.with-reason", "With reason"),
          tone: "primary" as const,
        },
      ]
    : [
        {
          index: "01",
          label: t("banking.unmatched-bank-lines", "Unmatched bank lines"),
          value: bankAccountId
            ? String(unmatchedQuery.data?.pagination.total ?? 0)
            : "0",
          meta: bankAccountId
            ? formatMoneyGBP(
                sumDecimalStrings(
                  (unmatchedQuery.data?.data ?? []).map((line) => line.amount),
                ),
              )
            : t("banking.select-a-bank", "Select a bank"),
          tone: "warn" as const,
        },
        {
          index: "02",
          label: t("banking.matched", "Matched"),
          value: "0",
          meta: selectedBank ? selectedBank.name : t("banking.no-session", "No session"),
          tone: "success" as const,
        },
        {
          index: "03",
          label: t("banking.charges-posted", "Charges posted"),
          value: "0",
          meta: t("banking.no-session", "No session"),
          tone: "info" as const,
        },
        {
          index: "04",
          label: t("banking.excluded", "Excluded"),
          value: "0",
          meta: t("banking.no-session", "No session"),
          tone: "primary" as const,
        },
      ];

  const sessionColumns: DataTableColumn<ReconciliationOut>[] = [
    {
      key: "asAt",
      header: t("banking.as-at", "As at"),
      render: (row) => formatDate(row.as_at_date),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={sessionTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "closing",
      header: t("banking.current-closing", "Current closing"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_current),
    },
    {
      key: "difference",
      header: t("common.difference", "Difference"),
      numeric: true,
      render: (row) =>
        row.difference_current !== null && row.difference_current !== undefined
          ? formatMoneyGBP(row.difference_current)
          : "—",
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-session-open-${row.id}`}
            onClick={() => selectSession(row.id)}
          >
            {t("banking.action-open", "Open")}
          </button>
        </span>
      ),
    },
  ];

  const lineColumns: DataTableColumn<BankTransactionLineOut>[] = [
    {
      key: "date",
      header: t("common.date", "Date"),
      render: (row) => formatDate(row.transaction_date),
    },
    {
      key: "description",
      header: t("banking.reference-description", "Reference / description"),
      render: (row) => (
        <span>
          {row.reference ?? row.description ?? "—"}
          {row.reference && row.description ? (
            <span className="cell-sub"> · {row.description}</span>
          ) : null}
          {row.reason ? <span className="cell-sub"> · {row.reason}</span> : null}
        </span>
      ),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "balance",
      header: t("banking.statement-balance", "Statement balance"),
      numeric: true,
      render: (row) =>
        row.statement_balance ? formatMoneyGBP(row.statement_balance) : "—",
    },
    {
      key: "state",
      header: t("banking.state", "State"),
      render: (row) => (
        <span className="row-flags">
          <StatusPill tone={stateTone(row.state)} done={row.state === "MATCHED"}>
            {row.state}
          </StatusPill>
          {row.matched_finalised ? (
            <StatusPill tone="muted">{t("banking.finalised", "Finalised")}</StatusPill>
          ) : null}
        </span>
      ),
    },
    {
      key: "journal",
      header: t("common.journal", "Journal"),
      render: (row) =>
        row.journal_entry_id && row.journal_number ? (
          <Link
            className="row-link"
            to="/finance/journals/$journalId"
            params={{ journalId: row.journal_entry_id }}
          >
            {row.journal_number}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-line-select-${row.id}`}
            onClick={() => selectLine(row)}
          >
            {row.id === selectedLineId ? t("banking.action-selected", "Selected") : t("banking.action-select", "Select")}
          </button>
        </span>
      ),
    },
  ];

  const candidateColumns: DataTableColumn<CandidateOut>[] = [
    {
      key: "journal",
      header: t("common.journal", "Journal"),
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/journals/$journalId"
          params={{ journalId: row.journal_id }}
        >
          {row.journal_number ?? "—"}
        </Link>
      ),
    },
    {
      key: "date",
      header: t("common.accounting-date", "Accounting date"),
      render: (row) => formatDate(row.accounting_date),
    },
    {
      key: "amount",
      header: t("banking.signed-amount", "Signed amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.signed_amount),
    },
    {
      key: "diff",
      header: t("banking.diff", "Diff"),
      render: (row) => (
        <span>
          {row.amount_diff !== null && row.amount_diff !== undefined
            ? formatMoneyGBP(row.amount_diff)
            : "—"}
          {row.date_diff_days !== null && row.date_diff_days !== undefined
            ? ` · ${row.date_diff_days}D`
            : ""}
        </span>
      ),
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => row.description ?? row.source_type ?? "—",
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          {canMutate ? (
            <button
              type="button"
              className="row-action"
              data-testid={`recon-candidate-match-${row.journal_line_id}`}
              disabled={matchMutation.isPending}
              onClick={() => matchMutation.mutate(row)}
            >
              {t("banking.action-match", "Match")}
            </button>
          ) : (
            "—"
          )}
        </span>
      ),
    },
  ];

  const filterActive = appliedState !== "";
  const inThisSession = Boolean(
    session && selectedLine && selectedLine.matched_session_id === session.id,
  );

  return (
    <>
      <PageHeader
        documentRail
        title={t("banking.bank-reconciliation", "Bank reconciliation")}
        subtitle={t(
          "banking.match-bank-lines-to-posted-journals-finalise",
          "Match bank lines to posted journals · Finalise locks the session",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("banking.bank-reconciliation", "Bank reconciliation") }]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={session ? sessionTone(session.status) : "muted"}>
                {session ? session.status : t("banking.no-session", "No session")}
              </StatusPill>
            </span>
            {canRun ? (
              <Button
                type="button"
                data-testid="recon-import-open"
                onClick={() => setImportOpen(true)}
              >
                {t("banking.import-statement", "Import statement")}
              </Button>
            ) : null}
          </>
        }
      />

      {actionError && !chargeOpen && !excludeOpen ? (
        <div className="error-state" role="alert">
          {actionError}
        </div>
      ) : null}

      <Panel aria-labelledby="recon-session-title">
        <PanelHead title={t("banking.reconciliation-session", "Reconciliation session")} id="recon-session-title" meta={t("banking.bank", "Bank")} />
        <form
          className="filter-bar"
          aria-label={t("banking.reconciliation-session-controls", "Reconciliation session controls")}
          onSubmit={(event) => {
            event.preventDefault();
            if (canRun && bankAccountId && asAtDate) {
              setDialogError(null);
              createSession.mutate();
            }
          }}
        >
          <div className="filter-field">
            <label htmlFor="recon-bank">{t("common.bank-account", "Bank account")}</label>
            <Select
              id="recon-bank"
              aria-label={t("common.bank-account", "Bank account")}
              data-testid="recon-bank-select"
              value={bankAccountId}
              onChange={(event) => selectBank(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending ? t("banking.loading-banks", "Loading banks") : t("banking.select-bank-account", "Select bank account")}
              </option>
              {bankAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="recon-as-at">{t("banking.as-at-date", "As at date")}</label>
            <Input
              id="recon-as-at"
              aria-label={t("banking.as-at-date", "As at date")}
              type="date"
              value={asAtDate}
              onChange={(event) => setAsAtDate(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button
              variant="primary"
              type="submit"
              disabled={!canRun || !bankAccountId || !asAtDate || createSession.isPending}
              data-testid="recon-create-session"
            >
              {createSession.isPending
                ? t("banking.action-opening", "Opening…")
                : t("banking.new-reconciliation", "New reconciliation")}
            </Button>
            {canRun ? (
              <Button
                type="button"
                disabled={!bankAccountId}
                data-testid="recon-import-open-2"
                onClick={() => setImportOpen(true)}
              >
                {t("banking.action-import", "Import")}
              </Button>
            ) : null}
          </div>
        </form>
        {!bankAccountId ? (
          <div className="empty-state">
            <strong>{t("banking.no-bank-selected", "No bank selected")}</strong>
            {t(
              "banking.select-a-bank-account-to-see-its",
              "Select a bank account to see its reconciliation sessions and unmatched lines.",
            )}
          </div>
        ) : sessionsQuery.isPending ? (
          <div className="empty-state">
            <strong>{t("banking.loading-sessions", "Loading sessions")}</strong>
            {t(
              "banking.reading-reconciliation-sessions-for-this-bank-account",
              "Reading reconciliation sessions for this bank account.",
            )}
          </div>
        ) : sessions.length === 0 ? (
          <div className="empty-state">
            <strong>{t("banking.no-sessions-for-this-bank", "No sessions for this bank")}</strong>
            {t(
              "banking.open-a-new-reconciliation-as-at-a",
              "Open a new reconciliation as at a date to begin matching.",
            )}
          </div>
        ) : (
          <DataTable
            columns={sessionColumns}
            rows={sessions}
            getRowKey={(row) => row.id}
            rowClassName={(row) => (row.id === sessionId ? "is-selected" : undefined)}
            caption={t(
              "banking.reconciliation-sessions-for-the-selected-bank-account",
              "Reconciliation sessions for the selected bank account with as-at date, status, current closing and difference.",
            )}
            emptyTitle={t("banking.no-sessions", "No sessions")}
            emptyMessage={t(
              "banking.no-reconciliation-sessions-for-this-bank-account",
              "No reconciliation sessions for this bank account.",
            )}
          />
        )}
      </Panel>

      <KpiStrip items={kpis} label={t("banking.reconciliation-summary", "Reconciliation summary")} />

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="recon-lines-title">
            <PanelHead
              title={t("banking.bank-lines", "Bank lines")}
              id="recon-lines-title"
              meta={
                session
                  ? t(
                    "banking.lines-lines-to-as-at-date",
                    "{lines} lines to {asAtDate}",
                    { lines: lines.length, asAtDate: formatDate(session.as_at_date) },
                  )
                  : t("banking.no-session-open", "No session open")
              }
            />
            <form
              className="filter-bar"
              aria-label={t("banking.bank-line-state-filter", "Bank line state filter")}
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedState(stateInput);
              }}
            >
              <div className="filter-field">
                <label htmlFor="recon-line-state">{t("banking.state", "State")}</label>
                <Select
                  id="recon-line-state"
                  aria-label={t("banking.line-state", "Line state")}
                  value={stateInput}
                  onChange={(event) =>
                    setStateInput(event.target.value as LineStateFilter)
                  }
                >
                  <option value="">{t("banking.all-states", "All states")}</option>
                  <option value="UNMATCHED">{t("banking.unmatched", "Unmatched")}</option>
                  <option value="MATCHED">{t("banking.matched", "Matched")}</option>
                  <option value="CHARGE">{t("common.charge", "Charge")}</option>
                  <option value="EXCLUDED">{t("banking.excluded", "Excluded")}</option>
                </Select>
              </div>
              <div className="filter-actions">
                <Button type="submit">{t("common.action-apply", "Apply")}</Button>
                <Button
                  onClick={() => {
                    setStateInput("");
                    setAppliedState("");
                  }}
                >
                  {t("common.action-reset", "Reset")}
                </Button>
              </div>
            </form>
            {!session ? (
              <div className="empty-state">
                <strong>{t("banking.no-session-open", "No session open")}</strong>
                {t(
                  "banking.open-or-create-a-session-to-work",
                  "Open or create a session to work its bank lines.",
                )}
              </div>
            ) : detailQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("banking.loading-bank-lines", "Loading bank lines")}</strong>
                {t("banking.reading-the-session", "Reading the session.")}
              </div>
            ) : detailQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    detailQuery.error,
                    t(
                      "banking.the-reconciliation-session-could-not-be-loaded",
                      "The reconciliation session could not be loaded.",
                    ),
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : (
              <DataTable
                columns={lineColumns}
                rows={filteredLines}
                getRowKey={(row) => row.id}
                onRowClick={selectLine}
                rowClassName={(row) =>
                  row.id === selectedLineId ? "is-selected" : undefined
                }
                caption={t(
                  "banking.bank-transactions-up-to-the-session-as",
                  "Bank transactions up to the session as-at date with signed amounts, derived reconciliation state and matched journal.",
                )}
                emptyTitle={filterActive ? t("banking.no-matching-lines", "No matching lines") : t("banking.no-bank-lines", "No bank lines")}
                emptyMessage={
                  filterActive
                    ? t("banking.no-lines-in-this-state-for-the", "No lines in this state for the current filters.")
                    : t("banking.no-bank-transactions-up-to-the-as", "No bank transactions up to the as-at date.")
                }
              />
            )}
          </Panel>

          {session ? (
            <Panel aria-labelledby="recon-selected-title">
              <PanelHead
                title={t("banking.selected-line", "Selected line")}
                id="recon-selected-title"
                meta={selectedLine ? formatDate(selectedLine.transaction_date) : t("common.none", "None")}
              />
              {!selectedLine ? (
                <div className="empty-state">
                  <strong>{t("banking.no-line-selected-2", "No line selected")}</strong>
                  {t(
                    "banking.select-a-bank-line-to-see-suggestions",
                    "Select a bank line to see suggestions and actions.",
                  )}
                </div>
              ) : (
                <PanelBody>
                  <dl data-testid="recon-selected-line">
                    <div className="kv">
                      <dt>{t("common.reference", "Reference")}</dt>
                      <dd>{selectedLine.reference ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("common.description", "Description")}</dt>
                      <dd>{selectedLine.description ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("common.amount", "Amount")}</dt>
                      <dd>{formatMoneyGBP(selectedLine.amount)}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("banking.state", "State")}</dt>
                      <dd>
                        <StatusPill
                          tone={stateTone(selectedLine.state)}
                          done={selectedLine.state === "MATCHED"}
                        >
                          {selectedLine.state}
                        </StatusPill>
                        {selectedLine.matched_finalised ? (
                          <>
                            {" "}
                            <StatusPill tone="muted">{t("banking.finalised", "Finalised")}</StatusPill>
                          </>
                        ) : null}
                      </dd>
                    </div>
                    {selectedLine.journal_number ? (
                      <div className="kv">
                        <dt>{t("common.journal", "Journal")}</dt>
                        <dd>
                          {selectedLine.journal_entry_id ? (
                            <Link
                              className="row-link"
                              to="/finance/journals/$journalId"
                              params={{ journalId: selectedLine.journal_entry_id }}
                            >
                              {selectedLine.journal_number}
                            </Link>
                          ) : (
                            selectedLine.journal_number
                          )}
                          {selectedLine.match_type
                            ? ` · ${plainCase(selectedLine.match_type.replaceAll("_", " "), false)}`
                            : ""}
                        </dd>
                      </div>
                    ) : null}
                    {selectedLine.state === "EXCLUDED" && selectedLine.reason ? (
                      <div className="kv">
                        <dt>{t("common.reason", "Reason")}</dt>
                        <dd>{selectedLine.reason}</dd>
                      </div>
                    ) : null}
                  </dl>

                  {isFinalised ? (
                    <p className="field-hint" data-testid="recon-finalised-note">
                      {t(
                        "banking.session-finalised-matches-are-locked-no-actions",
                        "Session finalised — matches are locked. No actions are available.",
                      )}
                    </p>
                  ) : null}

                  {canMutate && selectedLine.state === "UNMATCHED" ? (
                    <>
                      <div className="form-actions" data-testid="recon-unmatched-actions">
                        <Button
                          variant="primary"
                          type="button"
                          data-testid="recon-post-charge-open"
                          onClick={() => {
                            setDialogError(null);
                            setChargeOpen(true);
                          }}
                        >
                          {t("banking.post-charge", "Post charge")}
                        </Button>
                        <Button
                          type="button"
                          data-testid="recon-browse-toggle"
                          aria-pressed={browseAll}
                          onClick={() => {
                            setBrowseAll((value) => !value);
                            setCandidatePage(1);
                          }}
                        >
                          {browseAll ? t("banking.hide-all-unmatched", "Hide all unmatched") : t("banking.browse-all-unmatched", "Browse all unmatched")}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          data-testid="recon-exclude-open"
                          onClick={() => {
                            setDialogError(null);
                            setExcludeOpen(true);
                          }}
                        >
                          {t("banking.action-exclude", "Exclude")}
                        </Button>
                      </div>

                      <h3 className="panel-meta">{t("banking.exact-suggestions", "Exact suggestions")}</h3>
                      {suggestionsQuery.isPending ? (
                        <p className="field-hint">{t("banking.loading-suggestions", "Loading suggestions…")}</p>
                      ) : suggestionsQuery.isError ? (
                        <p className="field-error">
                          {apiErrorMessage(
                            suggestionsQuery.error,
                            t("banking.suggestions-could-not-be-loaded", "Suggestions could not be loaded."),
                          )}
                        </p>
                      ) : (suggestionsQuery.data?.exact.length ?? 0) === 0 ? (
                        <p className="field-hint">{t("banking.no-exact-suggestions", "No exact suggestions")}</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.exact ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption={t(
                            "banking.exact-match-suggestions-same-signed-amount-and",
                            "Exact match suggestions: same signed amount and date.",
                          )}
                          emptyTitle={t("banking.no-exact-suggestions", "No exact suggestions")}
                          emptyMessage={t("banking.no-exact-suggestions-for-this-line", "No exact suggestions for this line.")}
                        />
                      )}

                      <h3 className="panel-meta">
                        {t("banking.fuzzy-suggestions-0-01-3-days", "Fuzzy suggestions (±0.01 / ±3 days)")}
                      </h3>
                      {(suggestionsQuery.data?.fuzzy.length ?? 0) === 0 ? (
                        <p className="field-hint">{t("banking.no-fuzzy-suggestions", "No fuzzy suggestions")}</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.fuzzy ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption={t(
                            "banking.fuzzy-match-suggestions-within-0-01-and",
                            "Fuzzy match suggestions within 0.01 and 3 days, with amount and date differences.",
                          )}
                          emptyTitle={t("banking.no-fuzzy-suggestions", "No fuzzy suggestions")}
                          emptyMessage={t("banking.no-fuzzy-suggestions-for-this-line", "No fuzzy suggestions for this line.")}
                        />
                      )}

                      {browseAll ? (
                        <>
                          <h3 className="panel-meta">{t("banking.all-unmatched-journals", "All unmatched journals")}</h3>
                          {candidatesQuery.isPending ? (
                            <p className="field-hint">{t("banking.loading-candidates", "Loading candidates…")}</p>
                          ) : candidatesQuery.isError ? (
                            <p className="field-error">
                              {apiErrorMessage(
                                candidatesQuery.error,
                                t("banking.the-candidate-pool-could-not-be-loaded", "The candidate pool could not be loaded."),
                              )}
                            </p>
                          ) : (
                            <>
                              <DataTable
                                columns={candidateColumns}
                                rows={candidatesQuery.data?.data ?? []}
                                getRowKey={(row) => row.journal_line_id}
                                caption={t(
                                  "banking.manual-matching-pool-of-unmatched-journal-lines",
                                  "Manual matching pool of unmatched journal lines for this bank line.",
                                )}
                                emptyTitle={t("banking.no-candidates", "No candidates")}
                                emptyMessage={t(
                                  "banking.no-unmatched-journals-are-available-to-match",
                                  "No unmatched journals are available to match.",
                                )}
                              />
                              {candidatesQuery.data ? (
                                <Pagination
                                  page={candidatesQuery.data.pagination.page}
                                  pageSize={candidatesQuery.data.pagination.page_size}
                                  total={candidatesQuery.data.pagination.total}
                                  onPageChange={setCandidatePage}
                                  unit={t("banking.candidates", "candidates")}
                                />
                              ) : null}
                            </>
                          )}
                        </>
                      ) : null}
                    </>
                  ) : null}

                  {canMutate &&
                  inThisSession &&
                  selectedLine.state === "MATCHED" &&
                  selectedLine.match_type !== "CHARGE" ? (
                    <div className="form-actions">
                      <Button
                        type="button"
                        variant="danger"
                        data-testid="recon-unmatch-open"
                        onClick={() => {
                          setActionError(null);
                          setConfirmAction("unmatch");
                        }}
                      >
                        {t("banking.action-unmatch", "Unmatch")}
                      </Button>
                    </div>
                  ) : null}

                  {canMutate && inThisSession && selectedLine.state === "EXCLUDED" ? (
                    <div className="form-actions">
                      <Button
                        type="button"
                        data-testid="recon-unexclude-open"
                        onClick={() => {
                          setActionError(null);
                          setConfirmAction("unexclude");
                        }}
                      >
                        {t("banking.action-unexclude", "Unexclude")}
                      </Button>
                    </div>
                  ) : null}

                  {selectedLine.state === "CHARGE" ? (
                    <p className="field-hint">
                      {t("banking.charge-posted-for-this-line-journal-number-correct", "Charge posted for this line{journalNumber}. Correct it by reversing that journal.", { journalNumber: selectedLine.journal_number
                        ? ` · ${selectedLine.journal_number}`
                        : "" })}
                    </p>
                  ) : null}
                </PanelBody>
              )}
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("banking.reconciliation-summary-rail", "Reconciliation summary rail")}>
          <Panel aria-labelledby="recon-summary-title">
            <PanelHead title={t("banking.summary", "Summary")} id="recon-summary-title" meta={t("banking.session", "Session")} />
            <PanelBody>
              {session ? (
                <dl data-testid="recon-summary">
                  <div className="kv">
                    <dt>{t("common.bank-account", "Bank account")}</dt>
                    <dd>{selectedBank?.name ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.as-at", "As at")}</dt>
                    <dd>{formatDate(session.as_at_date)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.status", "Status")}</dt>
                    <dd>
                      <StatusPill tone={sessionTone(session.status)}>
                        {session.status}
                      </StatusPill>
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.opening", "Opening")}</dt>
                    <dd>{formatMoneyGBP(session.opening_balance)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.current-closing", "Current closing")}</dt>
                    <dd data-testid="recon-closing-current">
                      {formatMoneyGBP(session.closing_current)}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.statement-closing", "Statement closing")}</dt>
                    <dd>
                      {session.statement_closing_balance
                        ? formatMoneyGBP(session.statement_closing_balance)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.current-difference", "Current difference")}</dt>
                    <dd data-testid="recon-difference-current">
                      {session.difference_current !== null &&
                      session.difference_current !== undefined
                        ? formatMoneyGBP(session.difference_current)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.matched", "Matched")}</dt>
                    <dd>
                      {matchedLines.length} · {t(
                        "banking.charges-charge-lines-excluded-excluded-lines",
                        "Charges {chargeLines} · Excluded {excludedLines}",
                        { chargeLines: chargeLines.length, excludedLines: excludedLines.length },
                      )}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.version", "Version")}</dt>
                    <dd>{session.version}</dd>
                  </div>
                </dl>
              ) : (
                <p className="field-hint">
                  {t(
                    "banking.no-session-open-open-a-session-to",
                    "No session open. Open a session to see its opening, closing and difference.",
                  )}
                </p>
              )}
            </PanelBody>
            {session && !isFinalised && canFinalise ? (
              <PanelFoot>
                <Button
                  variant="primary"
                  className="btn-block"
                  type="button"
                  data-testid="recon-finalise-open"
                  onClick={() => {
                    setActionError(null);
                    setFinaliseOpen(true);
                  }}
                >
                  {t("banking.action-finalise", "Finalise")}
                </Button>
              </PanelFoot>
            ) : null}
          </Panel>
        </aside>
      </div>

      <PostChargeDialog
        open={chargeOpen}
        line={selectedLine}
        accounts={accountsQuery.data?.data ?? []}
        accountsLoading={accountsQuery.isPending}
        accountsError={accountsQuery.isError}
        busy={postChargeMutation.isPending}
        error={dialogError}
        onClose={() => {
          if (!postChargeMutation.isPending) {
            setChargeOpen(false);
            setDialogError(null);
          }
        }}
        onConfirm={(input) => postChargeMutation.mutate(input)}
      />

      <ExcludeDialog
        open={excludeOpen}
        line={selectedLine}
        busy={excludeMutation.isPending}
        error={dialogError}
        onClose={() => {
          if (!excludeMutation.isPending) {
            setExcludeOpen(false);
            setDialogError(null);
          }
        }}
        onConfirm={(reason) => excludeMutation.mutate(reason)}
      />

      <ConfirmDialog
        open={finaliseOpen}
        title={t("banking.finalise-reconciliation", "Finalise reconciliation")}
        description={t(
          "banking.finalising-locks-all-matches-permanently-no-further",
          "Finalising locks all matches permanently. No further matching, charges or exclusions can be made in this session.",
        )}
        confirmLabel={t("banking.action-finalise", "Finalise")}
        busy={finaliseMutation.isPending}
        error={actionError}
        onConfirm={() => finaliseMutation.mutate()}
        onClose={() => {
          if (!finaliseMutation.isPending) {
            setFinaliseOpen(false);
            setActionError(null);
          }
        }}
      />

      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction === "unmatch" ? t("banking.unmatch-bank-line", "Unmatch bank line") : t("banking.unexclude-bank-line", "Unexclude bank line")}
        description={
          selectedLine
            ? `${selectedLine.reference ?? selectedLine.description ?? t("banking.bank-line", "Bank line")} · ${formatMoneyGBP(selectedLine.amount)}. ${
                confirmAction === "unmatch"
                  ? t(
                    "banking.the-match-will-be-removed-and-the",
                    "The match will be removed and the line returns to unmatched.",
                  )
                  : t(
                    "banking.the-exclusion-will-be-cleared-and-the",
                    "The exclusion will be cleared and the line returns to unmatched.",
                  )
              }`
            : undefined
        }
        confirmLabel={confirmAction === "unmatch" ? t("banking.action-unmatch", "Unmatch") : t("banking.action-unexclude", "Unexclude")}
        busy={unmatchMutation.isPending || unexcludeMutation.isPending}
        error={actionError}
        onConfirm={() => {
          if (confirmAction === "unmatch") unmatchMutation.mutate();
          else if (confirmAction === "unexclude") unexcludeMutation.mutate();
        }}
        onClose={() => {
          if (!unmatchMutation.isPending && !unexcludeMutation.isPending) {
            setConfirmAction(null);
            setActionError(null);
          }
        }}
      />

      <StatementImportDialog
        open={importOpen}
        bankAccounts={bankAccounts}
        initialBankAccountId={bankAccountId}
        onClose={() => setImportOpen(false)}
      />
    </>
  );
}
