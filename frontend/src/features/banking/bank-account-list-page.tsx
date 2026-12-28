import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import {
  revealBankAccount,
  type BankAccountOut,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { bankAccountsQueryOptions } from "./queries";
import { RevealBankAccountDialog } from "./reveal-bank-account-dialog";
import { StatementImportDialog } from "./statement-import-dialog";

export interface BankAccountListPageProps {
  canEdit: boolean;
  canReveal: boolean;
  canRunReconciliation: boolean;
}

const PAGE_SIZE = 20;

/**
 * Company bank accounts (feature 13, R2R-30 quad list). Account numbers
 * arrive masked unless the caller holds accounting:bank:reveal. The name
 * links to the edit form; the action column carries at most two buttons
 * ([ REVEAL ] with the reveal scope, [ IMPORT ] with the run scope —
 * [ EDIT ]/[ VIEW ] only when neither applies), keeping the DESIGN.md
 * maximum-two inline row actions.
 */
export function BankAccountListPage({
  canEdit,
  canReveal,
  canRunReconciliation,
}: BankAccountListPageProps) {
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">("all");
  const [applied, setApplied] = useState<{
    search: string;
    isActive: boolean | undefined;
  }>({ search: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [revealed, setRevealed] = useState<BankAccountOut | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [importFor, setImportFor] = useState<BankAccountOut | null>(null);

  const query = useQuery(
    bankAccountsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );
  const allForImport = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    enabled: importFor !== null,
  });

  const reveal = useMutation({
    mutationFn: (account: BankAccountOut) => revealBankAccount(account.id),
    onSuccess: (full) => {
      setRevealed(full);
      setRevealError(null);
      void queryClient.invalidateQueries({ queryKey: ["banking", "bank-account"] });
    },
    onError: (error) => {
      setRevealError(
        apiErrorMessage(error, "The bank account details could not be revealed."),
      );
    },
  });

  const columns: DataTableColumn<BankAccountOut>[] = [
    {
      key: "name",
      header: "Name",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/bank-accounts/$bankAccountId"
          params={{ bankAccountId: row.id }}
          data-testid={`bank-account-edit-${row.id}`}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "gl",
      header: "GL account",
      render: (row) =>
        row.gl_account_code
          ? `${row.gl_account_code} · ${row.gl_account_name ?? ""}`
          : "—",
    },
    {
      key: "sortCode",
      header: "Sort code",
      render: (row) => row.sort_code ?? "—",
    },
    {
      key: "accountNumber",
      header: "Account number",
      render: (row) => row.account_number ?? "—",
    },
    {
      key: "openingBalance",
      header: "Opening balance",
      numeric: true,
      render: (row) => formatMoneyGBP(row.opening_balance),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          {canReveal ? (
            <button
              type="button"
              className="row-action"
              data-testid={`bank-account-reveal-${row.id}`}
              disabled={reveal.isPending}
              onClick={() => reveal.mutate(row)}
            >
              Reveal
            </button>
          ) : null}
          {canRunReconciliation ? (
            <button
              type="button"
              className="row-action"
              data-testid={`bank-account-import-${row.id}`}
              onClick={() => setImportFor(row)}
            >
              Import
            </button>
          ) : null}
          {!canReveal && !canRunReconciliation ? (
            <Link
              className="row-action"
              to="/finance/bank-accounts/$bankAccountId"
              params={{ bankAccountId: row.id }}
            >
              {canEdit ? "Edit" : "View"}
            </Link>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.isActive !== undefined;
  const rows = query.data?.data ?? [];

  return (
    <>
      <PageHeader
        title="Bank accounts"
        subtitle="Company bank accounts · Numbers masked without accounting:bank:reveal"
        breadcrumbs={[{ label: "Banking" }, { label: "Bank accounts" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/bank-accounts/new">
              New bank account
            </Link>
          ) : (
            <span className="cell-sub" data-testid="bank-account-list-read-only">
              Read only · accounting:bank:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="bank-accounts-title">
        <PanelHead
          title="Company bank accounts"
          id="bank-accounts-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Bank account filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              isActive:
                statusInput === "active"
                  ? true
                  : statusInput === "inactive"
                    ? false
                    : undefined,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="bank-account-search">Search</label>
            <Input
              id="bank-account-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="bank-account-status">Status</label>
            <Select
              id="bank-account-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as "all" | "active" | "inactive")
              }
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading bank accounts</strong>
            Reading company bank accounts.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The bank account list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption="Company bank accounts with GL account, masked sort code and account number, opening balance and status."
            emptyTitle={filterActive ? "No matching bank accounts" : "No bank accounts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No company bank accounts have been created yet."
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="Bank accounts"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <RevealBankAccountDialog
        open={revealed !== null || revealError !== null}
        account={revealed}
        error={revealError}
        busy={reveal.isPending}
        onClose={() => {
          setRevealed(null);
          setRevealError(null);
        }}
      />

      {canRunReconciliation ? (
        <StatementImportDialog
          open={importFor !== null}
          bankAccounts={allForImport.data?.data ?? (importFor ? [importFor] : [])}
          initialBankAccountId={importFor?.id ?? ""}
          onClose={() => setImportFor(null)}
        />
      ) : null}
    </>
  );
}
