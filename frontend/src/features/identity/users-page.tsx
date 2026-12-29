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
import { t } from "@/lib/labels";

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
      header: t("identity.login", "Login"),
      render: (row) => <span className="sku">{row.login}</span>,
    },
    {
      key: "name",
      header: t("identity.display-name", "Display name"),
      render: (row) => row.display_name,
    },
    {
      key: "roles",
      header: t("identity.roles", "Roles"),
      render: (row) => row.roles.map((role) => role.code).join(" · ") || t("common.none", "None"),
    },
    {
      key: "mfa",
      header: t("identity.mfa", "MFA"),
      render: (row) =>
        row.mfa_enrolled ? (
          <StatusPill tone="default">{t("identity.enrolled", "Enrolled")}</StatusPill>
        ) : row.mfa_required || row.roles.some((role) => role.requires_mfa) ? (
          <StatusPill tone="warning">{t("common.required", "Required")}</StatusPill>
        ) : (
          <StatusPill tone="muted">{t("identity.not-enrolled", "Not enrolled")}</StatusPill>
        ),
    },
    {
      key: "scope",
      header: t("identity.location-scope", "Location scope"),
      render: (row) =>
        row.location_scope ? row.location_scope.join(" · ") : t("common.all", "All"),
    },
    {
      key: "active",
      header: t("common.active", "Active"),
      render: (row) => (row.is_active ? t("common.yes", "Yes") : t("common.no", "No")),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) =>
        canManage ? (
          <Link
            className="row-action"
            to="/admin/users/$userId"
            params={{ userId: row.id }}
          >
            {t("common.edit", "Edit")}
          </Link>
        ) : (
          <span className="cell-sub">{t("identity.view-only", "View only")}</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("identity.users", "Users")}
        subtitle={t("identity.logins-roles-mfa-location-scope", "Logins · Roles · MFA · Location scope")}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("identity.users", "Users") }]}
        actions={
          canManage ? (
            <Link className="btn btn-primary" to="/admin/users/new">
              {t("identity.new-user", "New user")}
            </Link>
          ) : undefined
        }
      />
      <Panel aria-labelledby="users-title">
        <PanelHead
          title={t("identity.application-users", "Application users")}
          id="users-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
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
            <span>{t("common.search", "Search")}</span>
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("identity.login-or-display-name", "Login or display name")}
            />
          </label>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("identity.loading-users", "Loading users")}</strong>
            {t("identity.reading-the-identity-directory", "Reading the identity directory.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {query.error instanceof ApiError
                ? query.error.message
                : t("identity.the-user-list-could-not-be-loaded", "The user list could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "identity.application-users-with-login-display-name-roles",
              "Application users with login, display name, roles, MFA state, location scope and active flag.",
            )}
            emptyTitle={t("identity.no-users", "No users")}
            emptyMessage={t("common.no-matches-for-the-current-filters", "No matches for the current filters.")}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("identity.users-2", "users")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
