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
      header: "LOGIN",
      render: (row) => <span className="sku">{row.login}</span>,
    },
    {
      key: "name",
      header: "DISPLAY NAME",
      render: (row) => row.display_name,
    },
    {
      key: "roles",
      header: "ROLES",
      render: (row) => row.roles.map((role) => role.code).join(" · ") || "NONE",
    },
    {
      key: "mfa",
      header: "MFA",
      render: (row) =>
        row.mfa_enrolled ? (
          <StatusPill tone="default">ENROLLED</StatusPill>
        ) : row.mfa_required || row.roles.some((role) => role.requires_mfa) ? (
          <StatusPill tone="warning">REQUIRED</StatusPill>
        ) : (
          <StatusPill tone="muted">NOT ENROLLED</StatusPill>
        ),
    },
    {
      key: "scope",
      header: "LOCATION SCOPE",
      render: (row) =>
        row.location_scope ? row.location_scope.join(" · ") : "ALL",
    },
    {
      key: "active",
      header: "ACTIVE",
      render: (row) => (row.is_active ? "YES" : "NO"),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) =>
        canManage ? (
          <Link
            className="row-action"
            to="/admin/users/$userId"
            params={{ userId: row.id }}
          >
            [ EDIT ]
          </Link>
        ) : (
          <span className="cell-sub">VIEW ONLY</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="USERS"
        subtitle="LOGINS · ROLES · MFA · LOCATION SCOPE"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "USERS" }]}
        actions={
          canManage ? (
            <Link className="btn btn-primary" to="/admin/users/new">
              [ NEW USER ]
            </Link>
          ) : undefined
        }
      />
      <Panel aria-labelledby="users-title">
        <PanelHead
          title="APPLICATION USERS"
          id="users-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <span>SEARCH</span>
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="LOGIN OR DISPLAY NAME"
            />
          </label>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING USERS</strong>
            READING THE IDENTITY DIRECTORY.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {query.error instanceof ApiError
                ? query.error.message
                : "THE USER LIST COULD NOT BE LOADED."}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Application users with login, display name, roles, MFA state, location scope and active flag."
            emptyTitle="NO USERS"
            emptyMessage="NO MATCHES FOR THE CURRENT FILTERS."
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="USERS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
