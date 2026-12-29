import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { deactivateCustomerGroup, type CustomerGroupOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { customerGroupsQueryOptions } from "./queries";

export interface CustomerGroupListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function CustomerGroupListPage({ canEdit }: CustomerGroupListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">(
    "all",
  );
  const [applied, setApplied] = useState<{
    search: string;
    isActive: boolean | undefined;
  }>({ search: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<CustomerGroupOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    customerGroupsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (group: CustomerGroupOut) => deactivateCustomerGroup(group.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-groups"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-group"],
      });
      showToast(t(
        "partners.customer-group-deactivated-customers-keep-their-link",
        "Customer group deactivated. Customers keep their link.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-customer-group-could-not-be-deactivated",
          "The customer group could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<CustomerGroupOut>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/customer-groups/$customerGroupId"
          params={{ customerGroupId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "active",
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
          <Link
            className="row-action"
            to="/master-data/customer-groups/$customerGroupId"
            params={{ customerGroupId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              {t("common.action-deactivate", "Deactivate")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title={t("partners.customer-groups", "Customer groups")}
        subtitle={t("partners.groups-codes-active-state", "Groups · Codes · Active state")}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("partners.customer-groups", "Customer groups") }]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/customer-groups/new"
            >
              {t("partners.new-group", "New group")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="customer-group-list-read-only">
              {t(
                "partners.read-only-partners-customer-group-edit-required",
                "Read only · partners:customer-group:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="customer-groups-title">
        <PanelHead
          title={t("partners.customer-group-master", "Customer group master")}
          id="customer-groups-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("partners.customer-group-filters", "Customer group filters")}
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
            <label htmlFor="customer-group-search">{t("common.search", "Search")}</label>
            <Input
              id="customer-group-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="customer-group-status">{t("common.status", "Status")}</label>
            <Select
              id="customer-group-status"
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
            <strong>{t("partners.loading-customer-groups", "Loading customer groups")}</strong>
            {t("partners.reading-the-customer-group-master", "Reading the customer group master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                query.error,
                t(
                  "partners.the-customer-group-list-could-not-be",
                  "The customer group list could not be loaded.",
                ),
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
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "partners.customer-groups-with-code-name-and-active",
              "Customer groups with code, name and active status.",
            )}
            emptyTitle={filterActive ? t("partners.no-matching-groups", "No matching groups") : t("partners.no-customer-groups", "No customer groups")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "partners.no-customer-groups-have-been-created-yet",
                  "No customer groups have been created yet.",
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
              unit={t("partners.groups", "groups")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("partners.deactivate-customer-group", "Deactivate customer group")}
        description={
          pendingDeactivate
            ? t(
              "partners.pending-deactivate-pending-deactivate2-customers-keep-their",
              "{pendingDeactivate} · {pendingDeactivate2}. Customers keep their link; new records cannot pick it.",
              { pendingDeactivate: pendingDeactivate.code, pendingDeactivate2: pendingDeactivate.name },
            )
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivate.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
