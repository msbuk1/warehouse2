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
import type { WarehouseRecord } from "@/lib/api/warehouse";
import { deactivateWarehouse } from "@/lib/api/warehouse";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { t } from "@/lib/labels";

export interface WarehouseListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function WarehouseListPage({ canEdit }: WarehouseListPageProps) {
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
    useState<WarehouseRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    warehousesQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (warehouse: WarehouseRecord) =>
      deactivateWarehouse(warehouse.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouses"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouse"],
      });
      showToast(t(
        "master-data.warehouse-deactivated-locations-and-history-remain",
        "Warehouse deactivated. Locations and history remain.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-warehouse-could-not-be-deactivated",
          "The warehouse could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<WarehouseRecord>[] = [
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
          to="/master-data/warehouses/$warehouseId"
          params={{ warehouseId: row.id }}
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
            to="/master-data/warehouses/$warehouseId"
            params={{ warehouseId: row.id }}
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
        title={t("master-data.warehouses", "Warehouses")}
        subtitle={t("master-data.sites-codes-active-state", "Sites · Codes · Active state")}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("master-data.warehouses", "Warehouses") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/warehouses/new">
              {t("master-data.new-warehouse", "New warehouse")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="warehouse-list-read-only">
              {t(
                "master-data.read-only-warehouse-warehouse-edit-required",
                "Read only · warehouse:warehouse:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="warehouses-title">
        <PanelHead
          title={t("master-data.warehouse-master", "Warehouse master")}
          id="warehouses-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.warehouse-filters", "Warehouse filters")}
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
            <label htmlFor="warehouse-search">{t("common.search", "Search")}</label>
            <Input
              id="warehouse-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="warehouse-status">{t("common.status", "Status")}</label>
            <Select
              id="warehouse-status"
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
            <strong>{t("master-data.loading-warehouses", "Loading warehouses")}</strong>
            {t("master-data.reading-the-warehouse-master", "Reading the warehouse master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "master-data.the-warehouse-list-could-not-be-loaded",
                  "The warehouse list could not be loaded.",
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
              "master-data.warehouses-with-code-name-and-active-status",
              "Warehouses with code, name and active status.",
            )}
            emptyTitle={filterActive ? t("master-data.no-matching-warehouses", "No matching warehouses") : t("master-data.no-warehouses", "No warehouses")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("master-data.no-warehouses-have-been-created-yet", "No warehouses have been created yet.")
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
              unit={t("master-data.warehouses-2", "warehouses")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-warehouse", "Deactivate warehouse")}
        description={
          pendingDeactivate
            ? t(
              "master-data.pending-deactivate-pending-deactivate2-locations-and-stock-h",
              "{pendingDeactivate} · {pendingDeactivate2}. Locations and stock history remain.",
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
