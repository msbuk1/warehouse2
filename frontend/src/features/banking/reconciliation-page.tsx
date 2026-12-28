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
      showToast("Reconciliation session opened.");
    },
    onError: mutationError("The reconciliation session could not be opened."),
  });

  const matchMutation = useMutation({
    mutationFn: (candidate: CandidateOut) => {
      if (!sessionId || !selectedLineId) throw new Error("No line selected.");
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
      showToast(`Matched to ${candidate.journal_number ?? "journal line"}.`);
    },
    onError: mutationError("The line could not be matched."),
  });

  const unmatchMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error("No line selected.");
      return unmatchBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast("Match removed.");
    },
    onError: mutationError("The match could not be removed."),
  });

  const unexcludeMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !selectedLineId) throw new Error("No line selected.");
      return unexcludeBankTransaction(sessionId, selectedLineId, sessionEtag);
    },
    onSuccess: () => {
      setConfirmAction(null);
      setActionError(null);
      invalidateBanking();
      showToast("Exclusion cleared.");
    },
    onError: mutationError("The exclusion could not be cleared."),
  });

  const excludeMutation = useMutation({
    mutationFn: (reason: string) => {
      if (!sessionId || !selectedLineId) throw new Error("No line selected.");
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
      showToast("Bank line excluded.");
    },
    onError: mutationError("The bank line could not be excluded."),
  });

  const postChargeMutation = useMutation({
    mutationFn: (input: PostChargeInput) => {
      if (!sessionId || !selectedLineId) throw new Error("No line selected.");
      return postBankCharge(sessionId, selectedLineId, input, sessionEtag);
    },
    onSuccess: (result) => {
      setChargeOpen(false);
      setDialogError(null);
      setActionError(null);
      invalidateBanking();
      showToast(
        `Charge posted${result.data.journal_number ? ` · ${result.data.journal_number}` : ""}.`,
      );
    },
    onError: mutationError("The charge journal could not be posted."),
  });

  const finaliseMutation = useMutation({
    mutationFn: () => {
      if (!sessionId) throw new Error("No session selected.");
      return finaliseReconciliation(sessionId, sessionEtag);
    },
    onSuccess: () => {
      setFinaliseOpen(false);
      setActionError(null);
      invalidateBanking();
      showToast("Reconciliation finalised.");
    },
    onError: mutationError("The reconciliation could not be finalised."),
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
          label: "Unmatched",
          value: String(unmatchedLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(unmatchedLines.map((line) => line.amount)),
          ),
          tone: "warn" as const,
        },
        {
          index: "02",
          label: "Matched",
          value: String(matchedLines.length),
          meta: isFinalised ? "Final" : "In session",
          tone: "success" as const,
        },
        {
          index: "03",
          label: "Charges posted",
          value: String(chargeLines.length),
          meta: formatMoneyGBP(
            sumDecimalStrings(chargeLines.map((line) => line.amount)),
          ),
          tone: "info" as const,
        },
        {
          index: "04",
          label: "Excluded",
          value: String(excludedLines.length),
          meta: "With reason",
          tone: "primary" as const,
        },
      ]
    : [
        {
          index: "01",
          label: "Unmatched bank lines",
          value: bankAccountId
            ? String(unmatchedQuery.data?.pagination.total ?? 0)
            : "0",
          meta: bankAccountId
            ? formatMoneyGBP(
                sumDecimalStrings(
                  (unmatchedQuery.data?.data ?? []).map((line) => line.amount),
                ),
              )
            : "Select a bank",
          tone: "warn" as const,
        },
        {
          index: "02",
          label: "Matched",
          value: "0",
          meta: selectedBank ? selectedBank.name : "No session",
          tone: "success" as const,
        },
        {
          index: "03",
          label: "Charges posted",
          value: "0",
          meta: "No session",
          tone: "info" as const,
        },
        {
          index: "04",
          label: "Excluded",
          value: "0",
          meta: "No session",
          tone: "primary" as const,
        },
      ];

  const sessionColumns: DataTableColumn<ReconciliationOut>[] = [
    {
      key: "asAt",
      header: "As at",
      render: (row) => formatDate(row.as_at_date),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={sessionTone(row.status)}>{row.status}</StatusPill>
      ),
    },
    {
      key: "closing",
      header: "Current closing",
      numeric: true,
      render: (row) => formatMoneyGBP(row.closing_current),
    },
    {
      key: "difference",
      header: "Difference",
      numeric: true,
      render: (row) =>
        row.difference_current !== null && row.difference_current !== undefined
          ? formatMoneyGBP(row.difference_current)
          : "—",
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-session-open-${row.id}`}
            onClick={() => selectSession(row.id)}
          >
            Open
          </button>
        </span>
      ),
    },
  ];

  const lineColumns: DataTableColumn<BankTransactionLineOut>[] = [
    {
      key: "date",
      header: "Date",
      render: (row) => formatDate(row.transaction_date),
    },
    {
      key: "description",
      header: "Reference / description",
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
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "balance",
      header: "Statement balance",
      numeric: true,
      render: (row) =>
        row.statement_balance ? formatMoneyGBP(row.statement_balance) : "—",
    },
    {
      key: "state",
      header: "State",
      render: (row) => (
        <span className="row-flags">
          <StatusPill tone={stateTone(row.state)} done={row.state === "MATCHED"}>
            {row.state}
          </StatusPill>
          {row.matched_finalised ? (
            <StatusPill tone="muted">Finalised</StatusPill>
          ) : null}
        </span>
      ),
    },
    {
      key: "journal",
      header: "Journal",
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
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            data-testid={`recon-line-select-${row.id}`}
            onClick={() => selectLine(row)}
          >
            {row.id === selectedLineId ? "Selected" : "Select"}
          </button>
        </span>
      ),
    },
  ];

  const candidateColumns: DataTableColumn<CandidateOut>[] = [
    {
      key: "journal",
      header: "Journal",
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
      header: "Accounting date",
      render: (row) => formatDate(row.accounting_date),
    },
    {
      key: "amount",
      header: "Signed amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.signed_amount),
    },
    {
      key: "diff",
      header: "Diff",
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
      header: "Description",
      render: (row) => row.description ?? row.source_type ?? "—",
    },
    {
      key: "actions",
      header: "Action",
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
              Match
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
        title="Bank reconciliation"
        subtitle="Match bank lines to posted journals · Finalise locks the session"
        breadcrumbs={[{ label: "Banking" }, { label: "Bank reconciliation" }]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={session ? sessionTone(session.status) : "muted"}>
                {session ? session.status : "No session"}
              </StatusPill>
            </span>
            {canRun ? (
              <Button
                type="button"
                data-testid="recon-import-open"
                onClick={() => setImportOpen(true)}
              >
                Import statement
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
        <PanelHead title="Reconciliation session" id="recon-session-title" meta="Bank" />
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
            <label htmlFor="recon-bank">Bank account</label>
            <Select
              id="recon-bank"
              aria-label="Bank account"
              data-testid="recon-bank-select"
              value={bankAccountId}
              onChange={(event) => selectBank(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending ? "Loading banks" : "Select bank account"}
              </option>
              {bankAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="recon-as-at">As at date</label>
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
                ? "Opening…"
                : "New reconciliation"}
            </Button>
            {canRun ? (
              <Button
                type="button"
                disabled={!bankAccountId}
                data-testid="recon-import-open-2"
                onClick={() => setImportOpen(true)}
              >
                Import
              </Button>
            ) : null}
          </div>
        </form>
        {!bankAccountId ? (
          <div className="empty-state">
            <strong>No bank selected</strong>
            Select a bank account to see its reconciliation sessions and unmatched
            lines.
          </div>
        ) : sessionsQuery.isPending ? (
          <div className="empty-state">
            <strong>Loading sessions</strong>
            Reading reconciliation sessions for this bank account.
          </div>
        ) : sessions.length === 0 ? (
          <div className="empty-state">
            <strong>No sessions for this bank</strong>
            Open a new reconciliation as at a date to begin matching.
          </div>
        ) : (
          <DataTable
            columns={sessionColumns}
            rows={sessions}
            getRowKey={(row) => row.id}
            rowClassName={(row) => (row.id === sessionId ? "is-selected" : undefined)}
            caption="Reconciliation sessions for the selected bank account with as-at date, status, current closing and difference."
            emptyTitle="No sessions"
            emptyMessage="No reconciliation sessions for this bank account."
          />
        )}
      </Panel>

      <KpiStrip items={kpis} label="Reconciliation summary" />

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="recon-lines-title">
            <PanelHead
              title="Bank lines"
              id="recon-lines-title"
              meta={
                session
                  ? `${lines.length} lines to ${formatDate(session.as_at_date)}`
                  : "No session open"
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
                <label htmlFor="recon-line-state">State</label>
                <Select
                  id="recon-line-state"
                  aria-label="Line state"
                  value={stateInput}
                  onChange={(event) =>
                    setStateInput(event.target.value as LineStateFilter)
                  }
                >
                  <option value="">All states</option>
                  <option value="UNMATCHED">Unmatched</option>
                  <option value="MATCHED">Matched</option>
                  <option value="CHARGE">Charge</option>
                  <option value="EXCLUDED">Excluded</option>
                </Select>
              </div>
              <div className="filter-actions">
                <Button type="submit">Apply</Button>
                <Button
                  onClick={() => {
                    setStateInput("");
                    setAppliedState("");
                  }}
                >
                  Reset
                </Button>
              </div>
            </form>
            {!session ? (
              <div className="empty-state">
                <strong>No session open</strong>
                Open or create a session to work its bank lines.
              </div>
            ) : detailQuery.isPending ? (
              <div className="empty-state">
                <strong>Loading bank lines</strong>
                Reading the session.
              </div>
            ) : detailQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    detailQuery.error,
                    "The reconciliation session could not be loaded.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void detailQuery.refetch()}>Retry</Button>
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
                emptyTitle={filterActive ? "No matching lines" : "No bank lines"}
                emptyMessage={
                  filterActive
                    ? "No lines in this state for the current filters."
                    : "No bank transactions up to the as-at date."
                }
              />
            )}
          </Panel>

          {session ? (
            <Panel aria-labelledby="recon-selected-title">
              <PanelHead
                title="Selected line"
                id="recon-selected-title"
                meta={selectedLine ? formatDate(selectedLine.transaction_date) : "None"}
              />
              {!selectedLine ? (
                <div className="empty-state">
                  <strong>No line selected</strong>
                  Select a bank line to see suggestions and actions.
                </div>
              ) : (
                <PanelBody>
                  <dl data-testid="recon-selected-line">
                    <div className="kv">
                      <dt>Reference</dt>
                      <dd>{selectedLine.reference ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>Description</dt>
                      <dd>{selectedLine.description ?? "—"}</dd>
                    </div>
                    <div className="kv">
                      <dt>Amount</dt>
                      <dd>{formatMoneyGBP(selectedLine.amount)}</dd>
                    </div>
                    <div className="kv">
                      <dt>State</dt>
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
                            <StatusPill tone="muted">Finalised</StatusPill>
                          </>
                        ) : null}
                      </dd>
                    </div>
                    {selectedLine.journal_number ? (
                      <div className="kv">
                        <dt>Journal</dt>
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
                        <dt>Reason</dt>
                        <dd>{selectedLine.reason}</dd>
                      </div>
                    ) : null}
                  </dl>

                  {isFinalised ? (
                    <p className="field-hint" data-testid="recon-finalised-note">
                      Session finalised — matches are locked. No actions are
                      available.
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
                          Post charge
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
                          {browseAll ? "Hide all unmatched" : "Browse all unmatched"}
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
                          Exclude
                        </Button>
                      </div>

                      <h3 className="panel-meta">Exact suggestions</h3>
                      {suggestionsQuery.isPending ? (
                        <p className="field-hint">Loading suggestions…</p>
                      ) : suggestionsQuery.isError ? (
                        <p className="field-error">
                          {apiErrorMessage(
                            suggestionsQuery.error,
                            "Suggestions could not be loaded.",
                          )}
                        </p>
                      ) : (suggestionsQuery.data?.exact.length ?? 0) === 0 ? (
                        <p className="field-hint">No exact suggestions</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.exact ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption="Exact match suggestions: same signed amount and date."
                          emptyTitle="No exact suggestions"
                          emptyMessage="No exact suggestions for this line."
                        />
                      )}

                      <h3 className="panel-meta">
                        Fuzzy suggestions (±0.01 / ±3 days)
                      </h3>
                      {(suggestionsQuery.data?.fuzzy.length ?? 0) === 0 ? (
                        <p className="field-hint">No fuzzy suggestions</p>
                      ) : (
                        <DataTable
                          columns={candidateColumns}
                          rows={suggestionsQuery.data?.fuzzy ?? []}
                          getRowKey={(row) => row.journal_line_id}
                          caption="Fuzzy match suggestions within 0.01 and 3 days, with amount and date differences."
                          emptyTitle="No fuzzy suggestions"
                          emptyMessage="No fuzzy suggestions for this line."
                        />
                      )}

                      {browseAll ? (
                        <>
                          <h3 className="panel-meta">All unmatched journals</h3>
                          {candidatesQuery.isPending ? (
                            <p className="field-hint">Loading candidates…</p>
                          ) : candidatesQuery.isError ? (
                            <p className="field-error">
                              {apiErrorMessage(
                                candidatesQuery.error,
                                "The candidate pool could not be loaded.",
                              )}
                            </p>
                          ) : (
                            <>
                              <DataTable
                                columns={candidateColumns}
                                rows={candidatesQuery.data?.data ?? []}
                                getRowKey={(row) => row.journal_line_id}
                                caption="Manual matching pool of unmatched journal lines for this bank line."
                                emptyTitle="No candidates"
                                emptyMessage="No unmatched journals are available to match."
                              />
                              {candidatesQuery.data ? (
                                <Pagination
                                  page={candidatesQuery.data.pagination.page}
                                  pageSize={candidatesQuery.data.pagination.page_size}
                                  total={candidatesQuery.data.pagination.total}
                                  onPageChange={setCandidatePage}
                                  unit="Candidates"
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
                        Unmatch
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
                        Unexclude
                      </Button>
                    </div>
                  ) : null}

                  {selectedLine.state === "CHARGE" ? (
                    <p className="field-hint">
                      Charge posted for this line
                      {selectedLine.journal_number
                        ? ` · ${selectedLine.journal_number}`
                        : ""}
                      . Correct it by reversing that journal.
                    </p>
                  ) : null}
                </PanelBody>
              )}
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Reconciliation summary rail">
          <Panel aria-labelledby="recon-summary-title">
            <PanelHead title="Summary" id="recon-summary-title" meta="Session" />
            <PanelBody>
              {session ? (
                <dl data-testid="recon-summary">
                  <div className="kv">
                    <dt>Bank account</dt>
                    <dd>{selectedBank?.name ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>As at</dt>
                    <dd>{formatDate(session.as_at_date)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Status</dt>
                    <dd>
                      <StatusPill tone={sessionTone(session.status)}>
                        {session.status}
                      </StatusPill>
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Opening</dt>
                    <dd>{formatMoneyGBP(session.opening_balance)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Current closing</dt>
                    <dd data-testid="recon-closing-current">
                      {formatMoneyGBP(session.closing_current)}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Statement closing</dt>
                    <dd>
                      {session.statement_closing_balance
                        ? formatMoneyGBP(session.statement_closing_balance)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Current difference</dt>
                    <dd data-testid="recon-difference-current">
                      {session.difference_current !== null &&
                      session.difference_current !== undefined
                        ? formatMoneyGBP(session.difference_current)
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Matched</dt>
                    <dd>
                      {matchedLines.length} · Charges {chargeLines.length} ·
                      Excluded {excludedLines.length}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Version</dt>
                    <dd>{session.version}</dd>
                  </div>
                </dl>
              ) : (
                <p className="field-hint">
                  No session open. Open a session to see its opening, closing and
                  difference.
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
                  Finalise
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
        title="Finalise reconciliation"
        description="Finalising locks all matches permanently. No further matching, charges or exclusions can be made in this session."
        confirmLabel="Finalise"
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
        title={confirmAction === "unmatch" ? "Unmatch bank line" : "Unexclude bank line"}
        description={
          selectedLine
            ? `${selectedLine.reference ?? selectedLine.description ?? "Bank line"} · ${formatMoneyGBP(selectedLine.amount)}. ${
                confirmAction === "unmatch"
                  ? "The match will be removed and the line returns to unmatched."
                  : "The exclusion will be cleared and the line returns to unmatched."
              }`
            : undefined
        }
        confirmLabel={confirmAction === "unmatch" ? "Unmatch" : "Unexclude"}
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
