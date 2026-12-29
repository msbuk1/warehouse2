import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";
import type { SupplierItemOut } from "./api";
import { supplierItemsQueryOptions } from "./queries";

const PAGE_SIZE = 20;

type StatusFilter = "all" | "active" | "inactive";

const IS_ACTIVE: Record<StatusFilter, boolean | undefined> = {
  all: undefined,
  active: true,
  inactive: false,
};

export function SupplierItemListPage({ canEdit }: { canEdit: boolean }) {
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    status: StatusFilter;
  }>({ search: "", status: "all" });
  const [page, setPage] = useState(1);

  const query = useQuery(
    supplierItemsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: IS_ACTIVE[applied.status],
    }),
  );

  const columns: DataTableColumn<SupplierItemOut>[] = [
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => (
        <span>
          <span className="sku">{row.supplier_code}</span> · {row.supplier_name}
        </span>
      ),
    },
    {
      key: "partNumber",
      header: t("supplier-items.supplier-part-number", "Supplier part number"),
      render: (row) => row.supplier_part_number ?? "—",
    },
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/supplier-items/$supplierItemId"
          params={{ supplierItemId: row.id }}
        >
          {row.product_sku}
        </Link>
      ),
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => row.product_description,
    },
    {
      key: "price",
      header: t("supplier-items.agreed-price", "Agreed price"),
      numeric: true,
      render: (row) =>
        row.unit_cost === null ? "—" : `${row.unit_cost} ${row.currency_code}`,
    },
    {
      key: "leadTime",
      header: t("supplier-items.lead-days", "Lead, days"),
      numeric: true,
      render: (row) => row.lead_time_days ?? "—",
    },
    {
      key: "default",
      header: t("common.default", "Default"),
      render: (row) =>
        row.is_default ? <StatusPill tone="default">{t("common.default", "Default")}</StatusPill> : "—",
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
        <Link
          className="row-action"
          to="/master-data/supplier-items/$supplierItemId"
          params={{ supplierItemId: row.id }}
          aria-label={`${canEdit ? t("common.edit", "Edit") : t("common.view", "View")} ${row.supplier_code} ${row.product_sku}`}
        >
          {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
        </Link>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.status !== "all";

  return (
    <>
      <PageHeader
        title={t("supplier-items.supplier-items", "Supplier items")}
        subtitle={t(
          "supplier-items.each-suppliers-part-number-price-and-lead",
          "Each supplier's part number, price and lead time for a product",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("supplier-items.supplier-items", "Supplier items") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/supplier-items/new">
              {t("supplier-items.new-supplier-item", "New supplier item")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="supplier-item-list-read-only">
              {t(
                "supplier-items.read-only-catalog-product-edit-required",
                "Read only · catalog:product:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="supplier-items-title">
        <PanelHead
          title={t("supplier-items.supplier-items", "Supplier items")}
          id="supplier-items-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("supplier-items.supplier-item-filters", "Supplier item filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ search: searchInput.trim(), status: statusInput });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="supplier-item-search">{t("common.search", "Search")}</label>
            <Input
              id="supplier-item-search"
              type="search"
              maxLength={100}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t(
                "supplier-items.supplier-sku-description-or-part-number",
                "Supplier, SKU, description or part number",
              )}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="supplier-item-status">{t("common.status", "Status")}</label>
            <Select
              id="supplier-item-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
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
                setApplied({ search: "", status: "all" });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("supplier-items.loading-supplier-items", "Loading supplier items")}</strong>
            {t("supplier-items.reading-the-supplier-items", "Reading the supplier items.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {formatApiErrorMessage(
                query.error,
                t(
                  "supplier-items.the-supplier-items-could-not-be-loaded",
                  "The supplier items could not be loaded.",
                ),
              )}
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
              "supplier-items.supplier-items-with-supplier-part-number-product",
              "Supplier items with supplier, part number, product, agreed price, lead time, default and status.",
            )}
            emptyTitle={
              filterActive ? t("supplier-items.no-matching-supplier-items", "No matching supplier items") : t("supplier-items.no-supplier-items", "No supplier items")
            }
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "supplier-items.no-supplier-items-have-been-created-yet",
                  "No supplier items have been created yet.",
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
              unit={t("supplier-items.supplier-items-2", "supplier items")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
