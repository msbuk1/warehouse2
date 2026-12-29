import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { formatMoneyGBP } from "@/features/ledger/format";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { deactivateCustomer, type CustomerOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { customersQueryOptions } from "./queries";

export interface CustomerListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function CustomerListPage({ canEdit }: CustomerListPageProps) {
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
    useState<CustomerOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    customersQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (customer: CustomerOut) => deactivateCustomer(customer.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "customer"] });
      showToast(t("partners.customer-deactivated-history-remains", "Customer deactivated. History remains."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("partners.the-customer-could-not-be-deactivated", "The customer could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<CustomerOut>[] = [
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
          to="/master-data/customers/$customerId"
          params={{ customerId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "creditLimit",
      header: t("partners.credit-limit", "Credit limit"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.credit_limit),
    },
    {
      key: "creditHold",
      header: t("partners.credit-hold", "Credit hold"),
      render: (row) =>
        row.credit_hold ? (
          <StatusPill tone="muted">{t("partners.on-hold", "On hold")}</StatusPill>
        ) : (
          "—"
        ),
    },
    {
      key: "currency",
      header: t("common.currency", "Currency"),
      render: (row) => row.currency,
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
            to="/master-data/customers/$customerId"
            params={{ customerId: row.id }}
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
        title={t("partners.customers", "Customers")}
        subtitle={t(
          "partners.customer-master-credit-limits-and-holds",
          "Customer master · Credit limits and holds",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("partners.customers", "Customers") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/customers/new">
              {t("partners.new-customer", "New customer")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="customer-list-read-only">
              {t(
                "partners.read-only-partners-customer-edit-required",
                "Read only · partners:customer:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="customers-title">
        <PanelHead
          title={t("partners.customer-master", "Customer master")}
          id="customers-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("partners.customer-filters", "Customer filters")}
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
            <label htmlFor="customer-search">{t("common.search", "Search")}</label>
            <Input
              id="customer-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="customer-status">{t("common.status", "Status")}</label>
            <Select
              id="customer-status"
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
            <strong>{t("partners.loading-customers", "Loading customers")}</strong>
            {t("partners.reading-the-customer-master", "Reading the customer master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(query.error, t("common.the-customer-list-could-not-be-loaded", "The customer list could not be loaded."))}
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
              "partners.customers-with-code-name-credit-limit-credit",
              "Customers with code, name, credit limit, credit hold, currency and active status.",
            )}
            emptyTitle={filterActive ? t("partners.no-matching-customers", "No matching customers") : t("partners.no-customers", "No customers")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("partners.no-customers-have-been-created-yet", "No customers have been created yet.")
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
              unit={t("partners.customers-2", "customers")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("partners.deactivate-customer", "Deactivate customer")}
        description={
          pendingDeactivate
            ? t(
              "partners.pending-deactivate-pending-deactivate2-history-remains",
              "{pendingDeactivate} · {pendingDeactivate2}. History remains.",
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
