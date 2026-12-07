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
import { deactivateProduct, type ProductRecord } from "@/lib/api/catalog";
import { formatGBP } from "@/lib/sample-data";
import {
  productListCategories,
} from "@/features/master-data/constants";
import {
  productsQueryOptions,
  uomsQueryOptions,
} from "@/features/master-data/queries";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";

export interface ProductListPageProps {
  canEdit: boolean;
  canViewUoms: boolean;
}

const PAGE_SIZE = 20;

type StatusFilter = "all" | "active" | "inactive";

function statusValue(value: StatusFilter): boolean | undefined {
  if (value === "active") {
    return true;
  }
  if (value === "inactive") {
    return false;
  }
  return undefined;
}

function trackingLabel(product: ProductRecord): string {
  if (product.lot_tracked) {
    return `LOT · ${product.lot_policy ?? "—"}`;
  }
  if (product.serial_tracked) {
    return "SERIAL";
  }
  return "—";
}

export function ProductListPage({ canEdit, canViewUoms }: ProductListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [categoryInput, setCategoryInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    category: string;
    isActive: boolean | undefined;
  }>({ search: "", category: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<ProductRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    productsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      category: applied.category || undefined,
      isActive: applied.isActive,
    }),
  );

  const uomsQuery = useQuery({
    ...uomsQueryOptions({ pageSize: 100 }),
    enabled: canViewUoms,
  });

  const uomCodes = new Map(
    (uomsQuery.data?.data ?? []).map((uom) => [uom.id, uom.code]),
  );

  const deactivate = useMutation({
    mutationFn: (product: ProductRecord) => deactivateProduct(product.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "products"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product"],
      });
      showToast("PRODUCT DEACTIVATED. HISTORY AND STOCK REMAIN.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRODUCT COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<ProductRecord>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.sku}</span>,
    },
    {
      key: "description",
      header: "PRODUCT",
      render: (row) => (
        <Link
          className="row-link"
          to="/inventory/products/$productId"
          params={{ productId: row.id }}
        >
          {row.description}
        </Link>
      ),
    },
    {
      key: "category",
      header: "CATEGORY",
      render: (row) => row.category ?? "—",
    },
    {
      key: "uom",
      header: "UOM",
      render: (row) => uomCodes.get(row.uom_id) ?? "—",
    },
    {
      key: "retail",
      header: "RETAIL",
      numeric: true,
      render: (row) => formatGBP(Number(row.retail_price)),
    },
    {
      key: "wac",
      header: "WAC",
      numeric: true,
      render: (row) => formatGBP(Number(row.wac)),
    },
    {
      key: "lead",
      header: "LEAD",
      numeric: true,
      render: (row) => `${row.lead_time_days} D`,
    },
    {
      key: "tracking",
      header: "TRACKING",
      render: (row) => trackingLabel(row),
    },
    {
      key: "active",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/inventory/products/$productId"
            params={{ productId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DEACTIVATE ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.category !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="PRODUCTS"
        subtitle="SKU · UOM · TRACKING · RETAIL AND WEIGHTED AVERAGE COST"
        breadcrumbs={[{ label: "INVENTORY" }, { label: "PRODUCTS" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/inventory/products/new">
              [ NEW PRODUCT ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="product-list-read-only">
              READ ONLY · catalog:product:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="products-title">
        <PanelHead
          title="PRODUCT MASTER"
          id="products-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Product filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              category: categoryInput,
              isActive: statusValue(statusInput),
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="product-search">SEARCH</label>
            <Input
              id="product-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH SKU OR PRODUCT"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-category">CATEGORY</label>
            <Select
              id="product-category"
              value={categoryInput}
              onChange={(event) => setCategoryInput(event.target.value)}
            >
              <option value="">ALL</option>
              {productListCategories.map((category) => (
                <option key={category} value={category}>
                  {category.toUpperCase()}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="product-status">STATUS</label>
            <Select
              id="product-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">ALL</option>
              <option value="active">ACTIVE</option>
              <option value="inactive">INACTIVE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setCategoryInput("");
                setStatusInput("all");
                setApplied({ search: "", category: "", isActive: undefined });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING PRODUCTS</strong>
            READING THE PRODUCT MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE PRODUCT LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Products with SKU, description, category, unit of measure, retail price, weighted average cost, lead time, tracking and active status."
            emptyTitle={filterActive ? "NO MATCHING PRODUCTS" : "NO PRODUCTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO PRODUCTS HAVE BEEN CREATED YET."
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
              unit="PRODUCTS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE PRODUCT"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.sku} · ${pendingDeactivate.description}. STOCK AND HISTORY REMAIN; NEW LINES ARE BLOCKED.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
