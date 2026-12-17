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
      showToast("RECONCILIATION SESSION OPENED.");
    },
    onError: mutationError("THE RECONCILIATION SESSION COULD NOT BE OPENED."),
  });

  const matchMutation = useMutation({
    mutationFn: (candidate: CandidateOut) => {
      if (!sessionId || !selectedLineId) throw new Error("NO LINE SELECTED.");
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
      showToast(`MATCHED TO ${candidate.journal_number ?? "JOURNAL LINE"}.`);
    },
    onError: mutationError("THE LINE COULD NOT BE MATCHED."),
  });

  const unmatchMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error("NO LINE SELECTED.");
      return unmatchBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast("MATCH REMOVED.");
    },
    onError: mutationError("THE MATCH COULD NOT BE REMOVED."),
  });

  const unexcludeMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error("NO LINE SELECTED.");
      return unexcludeBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast("EXCLUSION CLEARED.");
    },
    onError: mutationError("THE EXCLUSION COULD NOT BE CLEARED."),
  });

  const excludeMutation = useMutation({
    mutationFn: (reason: string) => {
      if (!sessionId || !selectedLineId) throw new Error("NO LINE SELECTED.");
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
      showToast("BANK LINE EXCLUDED.");
    },
    onError: mutationError("THE BANK LINE COULD NOT BE EXCLUDED."),
  });

  const postChargeMutation = useMutation({
    mutationFn: (input: PostChargeInput) => {
      if (!sessionId || !selectedLineId) throw new Error("NO LINE SELECTED.");
      return postBankCharge(sessionId, selectedLineId, input, sessionEtag);
    },
    onSuccess: (result) => {
      setChargeOpen(false);
      setDialogError(null);
      setActionError(null);
      invalidateBanking();
      showToast(
        `CHARGE POSTED${result.data.journal_number ? ` · ${result.data.journal_number}` : ""}.`,
      );
    },
    onError: mutationError("THE CHARGE JOURNAL COULD NOT BE POSTED."),
  });

  const finaliseMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error("NO SESSION SELECTED.");
      return finaliseReconciliation(sessionId, sessionEtag);
    },
    onSuccess: () => {
      setFinaliseOpen(false);
      setActionError(null);
      invalidateBanking();
      showToast("RECONCILIATION FINALISED.");
    },
    onError: mutationError("THE RECONCILIATION COULD NOT BE FINALISED."),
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
          label: "UNMATCHED",
          value: String(unmatchedLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(unmatchedLines.map((line) => line.amount)),
          ),
          tone: "warn" as const,
        },
        {
          index: "02",
          label: "MATCHED",
          value: String(matchedLines.length),
          meta: isFinalised ? "FINAL" : "IN SESSION",
          tone: "success" as const,
        },
        {
          index: "03",
          label: "CHARGES POSTED",
          value: String(chargeLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(chargeLines.map((line) => line.amount)),
          ),
          tone: "info" as const,
        },
        {
          index: "04",
          label: "EXCLUDED",
          value: String(excludedLines.length),
          meta: "WITH REASON",
          tone: "primary" as const,
        },
      ]
    : [
        {
          index: "01",
          label: "UNMATCHED (BANK)",
          value: bankAccountId
            ? String(unmatchedQuery.data?.pagination.total ?? 0)
            : "0",
          meta: bankAccountId
            ? formatMoneyGBP(
                sumDecimalStrings(
                  (unmatchedQuery.data?.data ?? []).map((line) => line.amount),
                ),
              )
            : "SELECT A BANK",
          tone: "warn" as const,
        },
        {
          index: "02",
          label: "MATCHED",
          value: "0",
          meta: selectedBank ? selectedBank.name.toUpperCase() : "NO SESSION",
          tone: "success" as const,
        },
        {
          index: "03",
          label: "CHARGES POSTED",
          value: "0",
          meta: "NO SESSION",
          tone: "info" as const,
        },
        {
          index: "04",
          label: "EXCLUDED",
          value: "0",
          meta: "NO SESSION",
          tone: "primary" as const,
        },
      ];

  const sessionColumns: DataTableColumn<ReconciliationOut>[] = [
    {
      key: "asAt",
      header: "AS AT",
      render: (row) => formatDate(row.as_at_date),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={sessionTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "closing",
      header: "CLOSING (CURRENT)",
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_current),
    },
    {
      key: "difference",
      header: "DIFFERENCE",
      numeric: true,
      render: (row) =>
        row.difference_current !== null && row.difference_current !== undefined
          ? formatMoneyGBP(row.difference_current)
          : "—",
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-session-open-${row.id}`}
            onClick={() => selectSession(row.id)}
          >
            {row.id === sessionId ? "[ OPEN ]" : "[ OPEN ]"}
          </button>
        </span>
      ),
    },
  ];

  const lineColumns: DataTableColumn<BankTransactionLineOut>[] = [
    {
      key: "date",
      header: "DATE",
      render: (row) => formatDate(row.transaction_date),
    },
    {
      key: "description",
      header: "REFERENCE / DESCRIPTION",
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
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "balance",
      header: "STATEMENT BALANCE",
      numeric: true,
      render: (row) =>
        row.statement_balance ? formatMoneyGBP(row.statement_balance) : "—",
    },
    {
      key: "state",
      header: "STATE",
      render: (row) => (
        <span className="row-flags">
          <StatusPill tone={stateTone(row.state)} done={row.state === "MATCHED"}>
            {row.state}
          </StatusPill>
          {row.matched_finalised ? (
            <StatusPill tone="muted">FINALISED</StatusPill>
          ) : null}
        </span>
      ),
    },
    {
      key: "journal",
      header: "JOURNAL",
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
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-line-select-${row.id}`}
            onClick={() => selectLine(row)}
          >
            {row.id === selectedLineId ? "[ SELECTED ]" : "[ SELECT ]"}
          </button>
        </span>
      ),
    },
  ];

  const candidateColumns: DataTableColumn<CandidateOut>[] = [
    {
      key: "journal",
      header: "JOURNAL",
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
      header: "ACCOUNTING DATE",
      render: (row) => formatDate(row.accounting_date),
    },
    {
      key: "amount",
      header: "SIGNED AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.signed_amount),
    },
    {
      key: "diff",
      header: "DIFF",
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
      header: "DESCRIPTION",
      render: (row) => row.description ?? row.source_type ?? "—",
    },
    {
      key: "actions",
      header: "ACTION",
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
              [ MATCH ]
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
        title="BANK RECONCILIATION"
        subtitle="MATCH BANK LINES TO POSTED JOURNALS · FINALISE LOCKS THE SESSION"
        breadcrumbs={[{ label: "BANKING" }, { label: "BANK RECONCILIATION" }]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={session ? sessionTone(session.status) : "muted"}>
                {session ? session.status : "NO SESSION"}
              </StatusPill>
            </span>
            {canRun ? (
              <Button
                type="button"
                data-testid="recon-import-open"
                onClick={() => setImportOpen(true)}
              >
                [ IMPORT STATEMENT ]
              </Button>
            ) : null}
          </>
        }
      />

      {actionError && !chargeOpen && !excludeOpen ? (
        <div className="error-state" role="alert">
          [!] {actionError}
        </div>
      ) : null}

      <Panel aria-labelledby="recon-session-title">
        <PanelHead title="RECONCILIATION SESSION" id="recon-session-title" meta="BANK" />
        <form
          className="filter-bar"
          aria-label="Reconciliation session controls"
          onSubmit={(event) => {
            event.preventDefault();
            if (canRun && bankAccountId && asAtDate) {
              setDialogError(null);
              createSession.mutate();
            }
          }}
        >
          <div className="filter-field">
            <label htmlFor="recon-bank">BANK ACCOUNT</label>
            <Select
              id="recon-bank"
              aria-label="Bank account"
              data-testid="recon-bank-select"
              value={bankAccountId}
              onChange={(event) => selectBank(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending ? "LOADING BANKS" : "SELECT BANK ACCOUNT"}
              </option>
              {bankAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="recon-as-at">AS AT DATE</label>
            <Input
              id="recon-as-at"
              aria-label="As at date"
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
                ? "[ OPENING ... ]"
                : "[ NEW RECONCILIATION ]"}
            </Button>
            {canRun ? (
              <Button
                type="button"
                disabled={!bankAccountId}
                data-testid="recon-import-open-2"
                onClick={() => setImportOpen(true)}
              >
                [ IMPORT ]
              </Button>
            ) : null}
          </div>
        </form>
        {!bankAccountId ? (
          <div className="empty-state">
            <strong>NO BANK SELECTED</strong>
            SELECT A BANK ACCOUNT TO SEE ITS RECONCILIATION SESSIONS AND UNMATCHED
            LINES.
          </div>
        ) : sessionsQuery.isPending ? (
          <div className="empty-state">
            <strong>LOADING SESSIONS</strong>
            READING RECONCILIATION SESSIONS FOR THIS BANK ACCOUNT.
          </div>
        ) : sessions.length === 0 ? (
          <div className="empty-state">
            <strong>NO SESSIONS FOR THIS BANK</strong>
            OPEN A NEW RECONCILIATION AS AT A DATE TO BEGIN MATCHING.
          </div>
        ) : (
          <DataTable
            columns={sessionColumns}
            rows={sessions}
            getRowKey={(row) => row.id}
            rowClassName={(row) => (row.id === sessionId ? "is-selected" : undefined)}
            caption="Reconciliation sessions for the selected bank account with as-at date, status, current closing and difference."
            emptyTitle="NO SESSIONS"
            emptyMessage="NO RECONCILIATION SESSIONS FOR THIS BANK ACCOUNT."
          />
        )}
      </Panel>

      <KpiStrip items={kpis} label="Reconciliation summary" />

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="recon-lines-title">
            <PanelHead
              title="BANK LINES"
              id="recon-lines-title"
              meta={
                session
                  ? `${lines.length} LINES TO ${formatDate(session.as_at_date)}`
                  : "NO SESSION OPEN"
              }
            />
            <form
              className="filter-bar"
              aria-label="Bank line state filter"
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedState(stateInput);
              }}
            >
              <div className="filter-field">
                <label htmlFor="recon-line-state">STATE</label>
                <Select
                  id="recon-line-state"
                  aria-label="Line state"
                  value={stateInput}
                  onChange={(event) =>
                    setStateInput(event.target.value as LineStateFilter)
                  }
                >
                  <option value="">ALL STATES</option>
                  <option value="UNMATCHED">UNMATCHED</option>
                  <option value="MATCHED">MATCHED</option>
                  <option value="CHARGE">CHARGE</option>
                  <option value="EXCLUDED">EXCLUDED</option>
                </Select>
              </div>
              <div className="filter-actions">
                <Button type="submit">[ APPLY ]</Button>
                <Button
                  onClick={() => {
                    setStateInput("");
                    setAppliedState("");
                  }}
                >
                  [ RESET ]
                </Button>
              </div>
            </form>
            {!session ? (
              <div className="empty-state">
                <strong>NO SESSION OPEN</strong>
                OPEN OR CREATE A SESSION TO WORK ITS BANK LINES.
              </div>
            ) : detailQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING BANK LINES</strong>
                READING THE SESSION.
              </div>
            ) : detailQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!]{" "}
                  {apiErrorMessage(
                    detailQuery.error,
                    "THE RECONCILIATION SESSION COULD NOT BE LOADED.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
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
                caption="Bank transactions up to the session as-at date with signed amounts, derived reconciliation state and matched journal."
                emptyTitle={filterActive ? "NO MATCHING LINES" : "NO BANK LINES"}
                emptyMessage={
                  filterActive
                    ? "NO LINES IN THIS STATE FOR THE CURRENT FILTERS."
                    : "NO BANK TRANSACTIONS UP TO THE AS-AT DATE."
                }
              />
            )}
          </Panel>

          {session ? (
            <Panel aria-labelledby="recon-selected-title">
              <PanelHead
                title="SELECTED LINE"
                id="recon-selected-title"
                meta={selectedLine ? formatDate(selectedLine.transaction_date) : "NONE"}
              />
              {!selectedLine ? (
                <div className="empty-state">
                  <strong>NO LINE SELECTED</strong>
                  SELECT A BANK LINE TO SEE SUGGESTIONS AND ACTIONS.
                </div>
              ) : (
                <PanelBody>
                  <dl data-testid="recon-selected-line">
                    <div className="kv">
                      <dt>REFERENCE</dt>
                      <dd>{selectedLine.reference ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>DESCRIPTION</dt>
                      <dd>{selectedLine.description ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>AMOUNT</dt>
                      <dd>{formatMoneyGBP(selectedLine.amount)}</dd>
                    </div>
                    <div className="kv">
                      <dt>STATE</dt>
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
                            <StatusPill tone="muted">FINALISED</StatusPill>
                          </>
                        ) : null}
                      </dd>
                    </div>
                    {selectedLine.journal_number ? (
                      <div className="kv">
                        <dt>JOURNAL</dt>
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
                            ? ` · ${selectedLine.match_type}`
                            : ""}
                        </dd>
                      </div>
                    ) : null}
                    {selectedLine.state === "EXCLUDED" && selectedLine.reason ? (
                      <div className="kv">
                        <dt>REASON</dt>
                        <dd>{selectedLine.reason}</dd>
                      </div>
                    ) : null}
                  </dl>

                  {isFinalised ? (
                    <p className="field-hint" data-testid="recon-finalised-note">
                      SESSION FINALISED — MATCHES ARE LOCKED. NO ACTIONS ARE
                      AVAILABLE.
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
                          [ POST CHARGE ]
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
                          {browseAll ? "[ HIDE ALL UNMATCHED ]" : "[ BROWSE ALL UNMATCHED ]"}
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
                          [ EXCLUDE ]
                        </Button>
                      </div>

                      <h3 className="panel-meta">EXACT SUGGESTIONS</h3>
                      {suggestionsQuery.isPending ? (
                        <p className="field-hint">LOADING SUGGESTIONS ...</p>
                      ) : suggestionsQuery.isError ? (
                        <p className="field-error">
                          [!]{" "}
                          {apiErrorMessage(
                            suggestionsQuery.error,
                            "SUGGESTIONS COULD NOT BE LOADED.",
                          )}
                        </p>
                      ) : (suggestionsQuery.data?.exact.length ?? 0) === 0 ? (
                        <p className="field-hint">NO EXACT SUGGESTIONS</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.exact ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption="Exact match suggestions: same signed amount and date."
                          emptyTitle="NO EXACT SUGGESTIONS"
                          emptyMessage="NO EXACT SUGGESTIONS FOR THIS LINE."
                        />
                      )}

                      <h3 className="panel-meta">
                        FUZZY SUGGESTIONS (±0.01 / ±3 DAYS)
                      </h3>
                      {(suggestionsQuery.data?.fuzzy.length ?? 0) === 0 ? (
                        <p className="field-hint">NO FUZZY SUGGESTIONS</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.fuzzy ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption="Fuzzy match suggestions within 0.01 and 3 days, with amount and date differences."
                          emptyTitle="NO FUZZY SUGGESTIONS"
                          emptyMessage="NO FUZZY SUGGESTIONS FOR THIS LINE."
                        />
                      )}

                      {browseAll ? (
                        <>
                          <h3 className="panel-meta">ALL UNMATCHED JOURNALS</h3>
                          {candidatesQuery.isPending ? (
                            <p className="field-hint">LOADING CANDIDATES ...</p>
                          ) : candidatesQuery.isError ? (
                            <p className="field-error">
                              [!]{" "}
                              {apiErrorMessage(
                                candidatesQuery.error,
                                "THE CANDIDATE POOL COULD NOT BE LOADED.",
                              )}
                            </p>
                          ) : (
                            <>
                              <DataTable
                                columns={candidateColumns}
                                rows={candidatesQuery.data?.data ?? []}
                                getRowKey={(row) => row.journal_line_id}
                                caption="Manual matching pool of unmatched journal lines for this bank line."
                                emptyTitle="NO CANDIDATES"
                                emptyMessage="NO UNMATCHED JOURNALS ARE AVAILABLE TO MATCH."
                              />
                              {candidatesQuery.data ? (
                                <Pagination
                                  page={candidatesQuery.data.pagination.page}
                                  pageSize={candidatesQuery.data.pagination.page_size}
                                  total={candidatesQuery.data.pagination.total}
                                  onPageChange={setCandidatePage}
                                  unit="CANDIDATES"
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
                        [ UNMATCH ]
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
                        [ UNEXCLUDE ]
                      </Button>
                    </div>
                  ) : null}

                  {selectedLine.state === "CHARGE" ? (
                    <p className="field-hint">
                      CHARGE POSTED FOR THIS LINE
                      {selectedLine.journal_number
                        ? ` · ${selectedLine.journal_number}`
                        : ""}
                      . CORRECT IT BY REVERSING THAT JOURNAL.
                    </p>
                  ) : null}
                </PanelBody>
              )}
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Reconciliation summary rail">
          <Panel aria-labelledby="recon-summary-title">
            <PanelHead title="SUMMARY" id="recon-summary-title" meta="SESSION" />
            <PanelBody>
              {session ? (
                <dl data-testid="recon-summary">
                  <div className="kv">
                    <dt>BANK ACCOUNT</dt>
                    <dd>{selectedBank?.name ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>AS AT</dt>
                    <dd>{formatDate(session.as_at_date)}</dd>
                  </div>
                  <div className="kv">
                    <dt>STATUS</dt>
                    <dd>
                      <StatusPill tone={sessionTone(session.status)}>
                        {session.status}
                      </StatusPill>
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>OPENING</dt>
                    <dd>{formatMoneyGBP(session.opening_balance)}</dd>
                  </div>
                  <div className="kv">
                    <dt>CLOSING (CURRENT)</dt>
                    <dd data-testid="recon-closing-current">
                      {formatMoneyGBP(session.closing_current)}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>STATEMENT CLOSING</dt>
                    <dd>
                      {session.statement_closing_balance
                        ? formatMoneyGBP(session.statement_closing_balance)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>DIFFERENCE (CURRENT)</dt>
                    <dd data-testid="recon-difference-current">
                      {session.difference_current !== null &&
                      session.difference_current !== undefined
                        ? formatMoneyGBP(session.difference_current)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>MATCHED</dt>
                    <dd>
                      {matchedLines.length} · CHARGES {chargeLines.length} ·
                      EXCLUDED {excludedLines.length}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>VERSION</dt>
                    <dd>{session.version}</dd>
                  </div>
                </dl>
              ) : (
                <p className="field-hint">
                  NO SESSION OPEN. OPEN A SESSION TO SEE ITS OPENING, CLOSING AND
                  DIFFERENCE.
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
                  [ FINALISE ]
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
        title="FINALISE RECONCILIATION"
        description="FINALISING LOCKS ALL MATCHES PERMANENTLY. NO FURTHER MATCHING, CHARGES OR EXCLUSIONS CAN BE MADE IN THIS SESSION."
        confirmLabel="[ FINALISE ]"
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
        title={confirmAction === "unmatch" ? "UNMATCH BANK LINE" : "UNEXCLUDE BANK LINE"}
        description={
          selectedLine
            ? `${selectedLine.reference ?? selectedLine.description ?? "BANK LINE"} · ${formatMoneyGBP(selectedLine.amount)}. ${
                confirmAction === "unmatch"
                  ? "THE MATCH WILL BE REMOVED AND THE LINE RETURNS TO UNMATCHED."
                  : "THE EXCLUSION WILL BE CLEARED AND THE LINE RETURNS TO UNMATCHED."
              }`
            : undefined
        }
        confirmLabel={confirmAction === "unmatch" ? "[ UNMATCH ]" : "[ UNEXCLUDE ]"}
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
