import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Panel, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { deleteAccount, type AccountOut, type AccountType } from "./api";
import { ACCOUNT_TYPES } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { allAccountsQueryOptions } from "./queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface AccountListPageProps {
  canEdit: boolean;
}

function depthOf(
  account: AccountOut,
  byId: Map<string, AccountOut>,
): number {
  let depth = 0;
  let current = account;
  const seen = new Set<string>([account.id]);
  while (
    current.parent_id &&
    byId.has(current.parent_id) &&
    !seen.has(current.parent_id)
  ) {
    seen.add(current.parent_id);
    depth += 1;
    current = byId.get(current.parent_id) as AccountOut;
  }
  return depth;
}

interface AccountTreeRow {
  row: AccountOut;
  depth: number;
}

/**
 * DFS pre-order over the full filtered set: roots (no parent, or a parent
 * filtered out of the set) sorted by code, each parent immediately followed
 * by its descendants, siblings sorted by code. Depth is the number of
 * included ancestors, so a child whose parent is not in the fetched set
 * renders as a root at depth 0. Rows unreachable from a root (a parent
 * cycle) still render, in code order, at their `depthOf` depth.
 */
function orderAccountsTree(
  accounts: AccountOut[],
  collapsedIds: ReadonlySet<string> = new Set<string>(),
): AccountTreeRow[] {
  const byId = new Map(accounts.map((row) => [row.id, row]));
  const childrenByParent = new Map<string, AccountOut[]>();
  const roots: AccountOut[] = [];
  for (const account of accounts) {
    if (account.parent_id && byId.has(account.parent_id)) {
      const siblings = childrenByParent.get(account.parent_id) ?? [];
      siblings.push(account);
      childrenByParent.set(account.parent_id, siblings);
    } else {
      roots.push(account);
    }
  }
  const byCode = (a: AccountOut, b: AccountOut) =>
    a.code.localeCompare(b.code);
  roots.sort(byCode);
  for (const siblings of childrenByParent.values()) {
    siblings.sort(byCode);
  }

  const ordered: AccountTreeRow[] = [];
  const visited = new Set<string>();
  const visit = (account: AccountOut, depth: number) => {
    if (visited.has(account.id)) {
      return;
    }
    visited.add(account.id);
    ordered.push({ row: account, depth });
    if (collapsedIds.has(account.id)) {
      // Descendants stay visited-but-hidden would break the unreachable
      // pass below, so mark the whole subtree visited without emitting.
      const hideSubtree = (node: AccountOut) => {
        for (const child of childrenByParent.get(node.id) ?? []) {
          if (!visited.has(child.id)) {
            visited.add(child.id);
            hideSubtree(child);
          }
        }
      };
      hideSubtree(account);
      return;
    }
    for (const child of childrenByParent.get(account.id) ?? []) {
      visit(child, depth + 1);
    }
  };
  for (const root of roots) {
    visit(root, 0);
  }
  const unreachable = accounts
    .filter((account) => !visited.has(account.id))
    .sort(byCode);
  for (const account of unreachable) {
    visit(account, depthOf(account, byId));
  }
  return ordered;
}

export function AccountListPage({ canEdit }: AccountListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pendingDelete, setPendingDelete] = useState<AccountOut | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [typeInput, setTypeInput] = useState<AccountType | "">("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">(
    "all",
  );
  const [applied, setApplied] = useState<{
    search: string;
    accountType: AccountType | "";
    isActive: boolean | undefined;
  }>({ search: "", accountType: "", isActive: undefined });
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
    new Set<string>(),
  );

  // The chart of accounts is one hierarchy: fetch every account matching
  // the applied filters, not one server page.
  const query = useQuery(
    allAccountsQueryOptions({
      search: applied.search || undefined,
      accountType: applied.accountType,
      isActive: applied.isActive,
    }),
  );

  const deleteMutation = useMutation({
    mutationFn: (account: AccountOut) => deleteAccount(account.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "account"] });
      showToast(t("ledger.account-deleted-permanently", "Account deleted permanently."));
      setPendingDelete(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(
        apiErrorMessage(error, t("ledger.the-account-could-not-be-deleted", "The account could not be deleted.")),
      );
    },
  });

  const accountsWithChildren = useMemo(() => {
    const parents = new Set<string>();
    for (const account of query.data?.data ?? []) {
      if (account.parent_id) {
        parents.add(account.parent_id);
      }
    }
    return parents;
  }, [query.data?.data]);
  const toggleCollapsed = (accountId: string) => {
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  };

  const rows = useMemo(
    () => orderAccountsTree(query.data?.data ?? [], collapsedIds),
    [query.data?.data, collapsedIds],
  );

  const columns: DataTableColumn<AccountTreeRow>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: ({ row, depth }) => {
        const expanded = !collapsedIds.has(row.id);
        const canToggle = row.is_header && accountsWithChildren.has(row.id);
        return (
          <span
            className="sku"
            style={{
              paddingLeft: `${depth * 18}px`,
              fontWeight: row.is_header ? 600 : undefined,
            }}
            data-testid={`account-indent-${row.code}`}
          >
            {canToggle ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={
                  expanded
                    ? t("ledger.collapse-account", "Collapse account")
                    : t("ledger.expand-account", "Expand account")
                }
                data-testid={`account-toggle-${row.code}`}
                onClick={() => toggleCollapsed(row.id)}
              >
                {expanded ? (
                  <ChevronDown aria-hidden="true" />
                ) : (
                  <ChevronRight aria-hidden="true" />
                )}
              </button>
            ) : null}{" "}
            {row.code}
          </span>
        );
      },
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: ({ row }) => (
        <Link
          className="row-link"
          style={{ fontWeight: row.is_header ? 600 : undefined }}
          to="/finance/accounts/$accountId"
          params={{ accountId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: ({ row }) => sentenceCase(row.account_type),
    },
    {
      key: "flags",
      header: t("ledger.flags", "Flags"),
      render: ({ row }) => (
        <span className="row-flags">
          {row.is_header ? (
            <StatusPill tone="muted">{t("ledger.header", "Header")}</StatusPill>
          ) : null}
          {row.is_control ? (
            <StatusPill tone="muted">{t("ledger.control", "Control")}</StatusPill>
          ) : null}
          {row.is_system ? (
            <StatusPill tone="default">{t("common.system", "System")}</StatusPill>
          ) : null}
          {!row.is_header && !row.is_control && !row.is_system ? "—" : null}
        </span>
      ),
    },
    {
      key: "active",
      header: t("common.status", "Status"),
      render: ({ row }) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: ({ row }) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/accounts/$accountId"
            params={{ accountId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
          {canEdit && !row.is_system ? (
            <button
              type="button"
              className="row-action"
              data-testid={`account-delete-${row.code}`}
              onClick={() => {
                setDeleteError(null);
                setPendingDelete(row);
              }}
            >
              {t("common.action-delete", "Delete")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.accountType !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title={t("ledger.accounts", "Accounts")}
        subtitle={t(
          "ledger.chart-of-accounts-header-accounts-cannot-be",
          "Chart of accounts · Header accounts cannot be posted to",
        )}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.accounts", "Accounts") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/accounts/new">
              {t("ledger.new-account", "New account")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="account-list-read-only">
              {t(
                "ledger.read-only-accounting-account-edit-required",
                "Read only · accounting:account:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="accounts-title">
        <PanelHead
          title={t("ledger.chart-of-accounts", "Chart of accounts")}
          id="accounts-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("ledger.account-filters", "Account filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setApplied({
              search: searchInput.trim(),
              accountType: typeInput,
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
            <label htmlFor="account-search">{t("common.search", "Search")}</label>
            <Input
              id="account-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="account-type">{t("common.type", "Type")}</label>
            <Select
              id="account-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as AccountType | "")
              }
            >
              <option value="">{t("ledger.all-types", "All types")}</option>
              {ACCOUNT_TYPES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="account-status">{t("common.status", "Status")}</label>
            <Select
              id="account-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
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
                setTypeInput("");
                setStatusInput("all");
                setApplied({ search: "", accountType: "", isActive: undefined });
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
            <Button
              type="button"
              onClick={() =>
                setCollapsedIds(
                  new Set(
                    (query.data?.data ?? [])
                      .filter((account) => account.is_header)
                      .map((account) => account.id),
                  ),
                )
              }
            >
              {t("ledger.collapse-all", "Collapse all")}
            </Button>
            <Button type="button" onClick={() => setCollapsedIds(new Set<string>())}>
              {t("ledger.expand-all", "Expand all")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-accounts", "Loading accounts")}</strong>
            {t("ledger.reading-the-chart-of-accounts", "Reading the chart of accounts.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("ledger.the-account-list-could-not-be-loaded", "The account list could not be loaded."))}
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
            rowClassName={({ row }) => (row.is_header ? "gl-row-subtotal" : undefined)}
            getRowKey={({ row }) => row.id}
            caption={t(
              "ledger.chart-of-accounts-with-code-name-account",
              "Chart of accounts with code, name, account type, header control and system flags and active status.",
            )}
            emptyTitle={filterActive ? t("ledger.no-matching-accounts", "No matching accounts") : t("ledger.no-accounts", "No accounts")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("ledger.no-accounts-have-been-created-yet", "No accounts have been created yet.")
            }
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("ledger.delete-account", "Delete account")}
        description={
          pendingDelete
            ? t(
              "ledger.pending-delete-pending-delete2-this-is-permanent-and-is",
              "{pendingDelete} · {pendingDelete2}. This is permanent and is only possible when the account has no transactions, no children and no references.",
              { pendingDelete: pendingDelete.code, pendingDelete2: pendingDelete.name },
            )
            : undefined
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busy={deleteMutation.isPending}
        error={deleteError}
        onConfirm={() => {
          if (pendingDelete) {
            deleteMutation.mutate(pendingDelete);
          }
        }}
        onClose={() => {
          if (!deleteMutation.isPending) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
      />
    </>
  );
}
