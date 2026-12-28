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
      header: "Supplier",
      render: (row) => (
        <span>
          <span className="sku">{row.supplier_code}</span> · {row.supplier_name}
        </span>
      ),
    },
    {
      key: "partNumber",
      header: "Supplier part number",
      render: (row) => row.supplier_part_number ?? "—",
    },
    {
      key: "sku",
      header: "SKU",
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
      header: "Description",
      render: (row) => row.product_description,
    },
    {
      key: "price",
      header: "Agreed price",
      numeric: true,
      render: (row) =>
        row.unit_cost === null ? "—" : `${row.unit_cost} ${row.currency_code}`,
    },
    {
      key: "leadTime",
      header: "Lead, days",
      numeric: true,
      render: (row) => row.lead_time_days ?? "—",
    },
    {
      key: "default",
      header: "Default",
      render: (row) =>
        row.is_default ? <StatusPill tone="default">Default</StatusPill> : "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <Link
          className="row-action"
          to="/master-data/supplier-items/$supplierItemId"
          params={{ supplierItemId: row.id }}
          aria-label={`${canEdit ? "Edit" : "View"} ${row.supplier_code} ${row.product_sku}`}
        >
          {canEdit ? "Edit" : "View"}
        </Link>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.status !== "all";

  return (
    <>
      <PageHeader
        title="Supplier items"
        subtitle="Each supplier's part number, price and lead time for a product"
        breadcrumbs={[{ label: "Master data" }, { label: "Supplier items" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/supplier-items/new">
              New supplier item
            </Link>
          ) : (
            <span className="cell-sub" data-testid="supplier-item-list-read-only">
              Read only · catalog:product:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="supplier-items-title">
        <PanelHead
          title="Supplier items"
          id="supplier-items-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Supplier item filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ search: searchInput.trim(), status: statusInput });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="supplier-item-search">Search</label>
            <Input
              id="supplier-item-search"
              type="search"
              maxLength={100}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Supplier, SKU, description or part number"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="supplier-item-status">Status</label>
            <Select
              id="supplier-item-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", status: "all" });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading supplier items</strong>
            Reading the supplier items.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {formatApiErrorMessage(
                query.error,
                "The supplier items could not be loaded.",
              )}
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
            caption="Supplier items with supplier, part number, product, agreed price, lead time, default and status."
            emptyTitle={
              filterActive ? "No matching supplier items" : "No supplier items"
            }
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No supplier items have been created yet."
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
              unit="supplier items"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
