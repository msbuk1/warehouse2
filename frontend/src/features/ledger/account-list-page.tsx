import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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
function orderAccountsTree(accounts: AccountOut[]): AccountTreeRow[] {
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
      showToast("ACCOUNT DELETED PERMANENTLY.");
      setPendingDelete(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(
        apiErrorMessage(error, "THE ACCOUNT COULD NOT BE DELETED."),
      );
    },
  });

  const rows = useMemo(
    () => orderAccountsTree(query.data?.data ?? []),
    [query.data?.data],
  );

  const columns: DataTableColumn<AccountTreeRow>[] = [
    {
      key: "code",
      header: "CODE",
      render: ({ row, depth }) => (
        <span
          className="sku"
          style={{ paddingLeft: `${depth * 18}px` }}
          data-testid={`account-indent-${row.code}`}
        >
          {row.code}
        </span>
      ),
    },
    {
      key: "name",
      header: "NAME",
      render: ({ row }) => (
        <Link
          className="row-link"
          to="/finance/accounts/$accountId"
          params={{ accountId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "type",
      header: "TYPE",
      render: ({ row }) => row.account_type,
    },
    {
      key: "flags",
      header: "FLAGS",
      render: ({ row }) => (
        <span className="row-flags">
          {row.is_header ? (
            <StatusPill tone="muted">HEADER</StatusPill>
          ) : null}
          {row.is_control ? (
            <StatusPill tone="muted">CONTROL</StatusPill>
          ) : null}
          {row.is_system ? (
            <StatusPill tone="default">SYSTEM</StatusPill>
          ) : null}
          {!row.is_header && !row.is_control && !row.is_system ? "—" : null}
        </span>
      ),
    },
    {
      key: "active",
      header: "STATUS",
      render: ({ row }) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: ({ row }) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/accounts/$accountId"
            params={{ accountId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DELETE ]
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
        title="ACCOUNTS"
        subtitle="CHART OF ACCOUNTS · HEADER ACCOUNTS CANNOT BE POSTED TO"
        breadcrumbs={[{ label: "FINANCE" }, { label: "ACCOUNTS" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/accounts/new">
              [ NEW ACCOUNT ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="account-list-read-only">
              READ ONLY · accounting:account:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="accounts-title">
        <PanelHead
          title="CHART OF ACCOUNTS"
          id="accounts-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Account filters"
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
            <label htmlFor="account-search">SEARCH</label>
            <Input
              id="account-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CODE OR NAME"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="account-type">TYPE</label>
            <Select
              id="account-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as AccountType | "")
              }
            >
              <option value="">ALL TYPES</option>
              {ACCOUNT_TYPES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="account-status">STATUS</label>
            <Select
              id="account-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">ALL</option>
              <option value="active">ACTIVE</option>
              <option value="inactive">INACTIVE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setTypeInput("");
                setStatusInput("all");
                setApplied({ search: "", accountType: "", isActive: undefined });
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING ACCOUNTS</strong>
            READING THE CHART OF ACCOUNTS.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE ACCOUNT LIST COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={({ row }) => row.id}
            caption="Chart of accounts with code, name, account type, header control and system flags and active status."
            emptyTitle={filterActive ? "NO MATCHING ACCOUNTS" : "NO ACCOUNTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO ACCOUNTS HAVE BEEN CREATED YET."
            }
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="DELETE ACCOUNT"
        description={
          pendingDelete
            ? `${pendingDelete.code} · ${pendingDelete.name}. THIS IS PERMANENT AND IS ONLY POSSIBLE WHEN THE ACCOUNT HAS NO TRANSACTIONS, NO CHILDREN AND NO REFERENCES.`
            : undefined
        }
        confirmLabel="[ DELETE ]"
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
