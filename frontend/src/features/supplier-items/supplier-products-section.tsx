import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { StatusPill } from "@/components/ui/status-pill";
import { formatApiErrorMessage } from "@/lib/api/client";
import type { SupplierItemOut } from "./api";
import { supplierItemsQueryOptions } from "./queries";

const PAGE_SIZE = 10;

const columns: DataTableColumn<SupplierItemOut>[] = [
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
    key: "partNumber",
    header: "Supplier part number",
    render: (row) => row.supplier_part_number ?? "—",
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
    key: "status",
    header: "Status",
    render: (row) => (
      <StatusPill tone={row.is_active ? "default" : "muted"}>
        {row.is_active ? "Active" : "Inactive"}
      </StatusPill>
    ),
  },
];

/**
 * The supplier's half of the supplier item (feature 41): the same records as
 * the product's Suppliers section, seen from the other side.
 */
export function SupplierProductsSection({
  supplierId,
  canView,
  canEdit,
  ordinal,
}: {
  supplierId: string;
  /** catalog:product:view */
  canView: boolean;
  /** catalog:product:edit */
  canEdit: boolean;
  ordinal: string;
}) {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...supplierItemsQueryOptions({ supplierId, page, pageSize: PAGE_SIZE }),
    enabled: canView,
  });

  return (
    <section className="form-section" aria-labelledby="supplier-products">
      <div className="form-section-head">
        <span className="ordinal">{ordinal}</span>
        <h2 id="supplier-products">Products</h2>
        <span className="panel-meta">
          {query.data ? `${query.data.pagination.total} supplier items` : ""}
        </span>
      </div>
      {!canView ? (
        <div className="panel-body">
          <div className="empty-state" data-testid="supplier-products-scope">
            The product catalogue requires catalog:product:view.
          </div>
        </div>
      ) : query.isPending ? (
        <div className="panel-body">
          <div className="empty-state">Loading supplier items…</div>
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
        <>
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Products bought from this supplier, with its part number, agreed price and lead time."
            emptyTitle="No products"
            emptyMessage="Add a product to record this supplier's part number, price and lead time."
          />
          <Pagination
            page={query.data.pagination.page}
            pageSize={query.data.pagination.page_size}
            total={query.data.pagination.total}
            onPageChange={setPage}
            unit="supplier items"
          />
        </>
      )}
      {canView && canEdit ? (
        <div className="panel-body">
          <div className="form-actions">
            <Link
              className="btn"
              to="/master-data/supplier-items/new"
              search={{ supplierId }}
            >
              Add product
            </Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
