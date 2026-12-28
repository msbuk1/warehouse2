import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { usersQueryOptions } from "@/features/identity/queries";
import { ApiError } from "@/lib/api/client";
import type { UserRecord } from "@/lib/api/identity";

export interface UsersPageProps {
  canManage: boolean;
}

const PAGE_SIZE = 20;

export function UsersPage({ canManage }: UsersPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = useQuery(
    usersQueryOptions({ page, pageSize: PAGE_SIZE, search }),
  );

  const columns: DataTableColumn<UserRecord>[] = [
    {
      key: "login",
      header: "Login",
      render: (row) => <span className="sku">{row.login}</span>,
    },
    {
      key: "name",
      header: "Display name",
      render: (row) => row.display_name,
    },
    {
      key: "roles",
      header: "Roles",
      render: (row) => row.roles.map((role) => role.code).join(" · ") || "None",
    },
    {
      key: "mfa",
      header: "MFA",
      render: (row) =>
        row.mfa_enrolled ? (
          <StatusPill tone="default">Enrolled</StatusPill>
        ) : row.mfa_required || row.roles.some((role) => role.requires_mfa) ? (
          <StatusPill tone="warning">Required</StatusPill>
        ) : (
          <StatusPill tone="muted">Not enrolled</StatusPill>
        ),
    },
    {
      key: "scope",
      header: "Location scope",
      render: (row) =>
        row.location_scope ? row.location_scope.join(" · ") : "All",
    },
    {
      key: "active",
      header: "Active",
      render: (row) => (row.is_active ? "Yes" : "No"),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) =>
        canManage ? (
          <Link
            className="row-action"
            to="/admin/users/$userId"
            params={{ userId: row.id }}
          >
            Edit
          </Link>
        ) : (
          <span className="cell-sub">View only</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Users"
        subtitle="Logins · Roles · MFA · Location scope"
        breadcrumbs={[{ label: "System" }, { label: "Users" }]}
        actions={
          canManage ? (
            <Link className="btn btn-primary" to="/admin/users/new">
              New user
            </Link>
          ) : undefined
        }
      />
      <Panel aria-labelledby="users-title">
        <PanelHead
          title="Application users"
          id="users-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSearch(searchInput.trim());
          }}
        >
          <label className="filter-field filter-search">
            <span>Search</span>
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Login or display name"
            />
          </label>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading users</strong>
            Reading the identity directory.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {query.error instanceof ApiError
                ? query.error.message
                : "The user list could not be loaded."}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Application users with login, display name, roles, MFA state, location scope and active flag."
            emptyTitle="No users"
            emptyMessage="No matches for the current filters."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="users"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
