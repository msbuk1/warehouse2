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
import {
  deactivateSupplier,
  maskedBankLabel,
  type SupplierOut,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { suppliersQueryOptions } from "./queries";

export interface SupplierListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function SupplierListPage({ canEdit }: SupplierListPageProps) {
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
    useState<SupplierOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    suppliersQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (supplier: SupplierOut) => deactivateSupplier(supplier.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "supplier"] });
      showToast(t("partners.supplier-deactivated-history-remains", "Supplier deactivated. History remains."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("partners.the-supplier-could-not-be-deactivated", "The supplier could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<SupplierOut>[] = [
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
          to="/master-data/suppliers/$supplierId"
          params={{ supplierId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "currency",
      header: t("common.currency", "Currency"),
      render: (row) => row.currency,
    },
    {
      key: "leadTime",
      header: t("partners.lead-time", "Lead time"),
      numeric: true,
      render: (row) =>
        row.lead_time_days === null ? "—" : t("partners.lead-time-days-days", "{leadTimeDays} days", { leadTimeDays: row.lead_time_days }),
    },
    {
      key: "bankAccount",
      header: t("common.bank-account", "Bank account"),
      render: (row) => maskedBankLabel(row),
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
            to="/master-data/suppliers/$supplierId"
            params={{ supplierId: row.id }}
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
        title={t("common.suppliers", "Suppliers")}
        subtitle={t("partners.supplier-master-bank-details-masked", "Supplier master · Bank details masked")}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("common.suppliers", "Suppliers") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/suppliers/new">
              {t("partners.new-supplier", "New supplier")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="supplier-list-read-only">
              {t(
                "partners.read-only-partners-supplier-edit-required",
                "Read only · partners:supplier:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="suppliers-title">
        <PanelHead
          title={t("partners.supplier-master", "Supplier master")}
          id="suppliers-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("partners.supplier-filters", "Supplier filters")}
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
            <label htmlFor="supplier-search">{t("common.search", "Search")}</label>
            <Input
              id="supplier-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="supplier-status">{t("common.status", "Status")}</label>
            <Select
              id="supplier-status"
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
            <strong>{t("partners.loading-suppliers", "Loading suppliers")}</strong>
            {t("partners.reading-the-supplier-master", "Reading the supplier master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded."))}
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
              "partners.suppliers-with-code-name-currency-lead-time",
              "Suppliers with code, name, currency, lead time, masked bank account and active status.",
            )}
            emptyTitle={filterActive ? t("partners.no-matching-suppliers", "No matching suppliers") : t("partners.no-suppliers", "No suppliers")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("partners.no-suppliers-have-been-created-yet", "No suppliers have been created yet.")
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
              unit={t("partners.suppliers", "suppliers")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("partners.deactivate-supplier", "Deactivate supplier")}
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
