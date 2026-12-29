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
import { t } from "@/lib/labels";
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
 * (Reveal with the reveal scope, Import with the run scope —
 * Edit/View only when neither applies), keeping the DESIGN.md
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
        apiErrorMessage(error, t(
          "banking.the-bank-account-details-could-not-be",
          "The bank account details could not be revealed.",
        )),
      );
    },
  });

  const columns: DataTableColumn<BankAccountOut>[] = [
    {
      key: "name",
      header: t("common.name", "Name"),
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
      header: t("banking.gl-account", "GL account"),
      render: (row) =>
        row.gl_account_code
          ? `${row.gl_account_code} · ${row.gl_account_name ?? ""}`
          : "—",
    },
    {
      key: "sortCode",
      header: t("banking.sort-code", "Sort code"),
      render: (row) => row.sort_code ?? "—",
    },
    {
      key: "accountNumber",
      header: t("banking.account-number", "Account number"),
      render: (row) => row.account_number ?? "—",
    },
    {
      key: "openingBalance",
      header: t("common.opening-balance", "Opening balance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.opening_balance),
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
          {canReveal ? (
            <button
              type="button"
              className="row-action"
              data-testid={`bank-account-reveal-${row.id}`}
              disabled={reveal.isPending}
              onClick={() => reveal.mutate(row)}
            >
              {t("banking.action-reveal", "Reveal")}
            </button>
          ) : null}
          {canRunReconciliation ? (
            <button
              type="button"
              className="row-action"
              data-testid={`bank-account-import-${row.id}`}
              onClick={() => setImportFor(row)}
            >
              {t("banking.action-import", "Import")}
            </button>
          ) : null}
          {!canReveal && !canRunReconciliation ? (
            <Link
              className="row-action"
              to="/finance/bank-accounts/$bankAccountId"
              params={{ bankAccountId: row.id }}
            >
              {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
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
        title={t("banking.bank-accounts", "Bank accounts")}
        subtitle={t(
          "banking.company-bank-accounts-numbers-masked-without-accounting",
          "Company bank accounts · Numbers masked without accounting:bank:reveal",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("banking.bank-accounts", "Bank accounts") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/bank-accounts/new">
              {t("banking.new-bank-account", "New bank account")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="bank-account-list-read-only">
              {t(
                "banking.read-only-accounting-bank-edit-required",
                "Read only · accounting:bank:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="bank-accounts-title">
        <PanelHead
          title={t("banking.company-bank-accounts", "Company bank accounts")}
          id="bank-accounts-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("banking.bank-account-filters", "Bank account filters")}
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
            <label htmlFor="bank-account-search">{t("common.search", "Search")}</label>
            <Input
              id="bank-account-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-name", "Search name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="bank-account-status">{t("common.status", "Status")}</label>
            <Select
              id="bank-account-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as "all" | "active" | "inactive")
              }
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="active">{t("common.active", "Active")}</option>
              <option value="inactive">{t("common.inactive", "Inactive")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("common.loading-bank-accounts", "Loading bank accounts")}</strong>
            {t("banking.reading-company-bank-accounts", "Reading company bank accounts.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("banking.the-bank-account-list-could-not-be", "The bank account list could not be loaded."),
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
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption={t(
              "banking.company-bank-accounts-with-gl-account-masked",
              "Company bank accounts with GL account, masked sort code and account number, opening balance and status.",
            )}
            emptyTitle={filterActive ? t("banking.no-matching-bank-accounts", "No matching bank accounts") : t("banking.no-bank-accounts", "No bank accounts")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "banking.no-company-bank-accounts-have-been-created",
                  "No company bank accounts have been created yet.",
                )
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
              unit={t("banking.bank-accounts-2", "bank accounts")}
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
