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
import { t } from "@/lib/labels";
import { formatGBP } from "@/lib/sample-data";
import {
  productCategoriesQueryOptions,
  productsQueryOptions,
  productTypesQueryOptions,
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
    return t("master-data.lot-lot-policy", "Lot · {lotPolicy}", { lotPolicy: product.lot_policy ?? "—" });
  }
  if (product.serial_tracked) {
    return t("common.serial", "Serial");
  }
  return "—";
}

export function ProductListPage({ canEdit, canViewUoms }: ProductListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [categoryInput, setCategoryInput] = useState("");
  const [typeInput, setTypeInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    categoryCode: string;
    typeCode: string;
    isActive: boolean | undefined;
  }>({ search: "", categoryCode: "", typeCode: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<ProductRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    productsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      categoryCode: applied.categoryCode || undefined,
      typeCode: applied.typeCode || undefined,
      isActive: applied.isActive,
    }),
  );

  const categoriesQuery = useQuery(productCategoriesQueryOptions({ pageSize: 100 }));
  const productTypesQuery = useQuery(productTypesQueryOptions({ pageSize: 100 }));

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
      showToast(t(
        "master-data.product-deactivated-history-and-stock-remain",
        "Product deactivated. History and stock remain.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("master-data.the-product-could-not-be-deactivated", "The product could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<ProductRecord>[] = [
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.sku}</span>,
    },
    {
      key: "description",
      header: t("common.product", "Product"),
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
      header: t("common.category", "Category"),
      render: (row) => (
        <>
          <span className="sku">{row.category_code}</span> · {row.category_name}
        </>
      ),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => (
        <>
          <span className="sku">{row.type_code}</span> · {row.type_name}
        </>
      ),
    },
    {
      key: "uom",
      header: t("common.uom", "UOM"),
      render: (row) => uomCodes.get(row.uom_id) ?? "—",
    },
    {
      key: "retail",
      header: t("master-data.retail", "Retail"),
      numeric: true,
      render: (row) => formatGBP(Number(row.retail_price)),
    },
    {
      key: "wac",
      header: t("master-data.wac", "WAC"),
      numeric: true,
      render: (row) => formatGBP(Number(row.wac)),
    },
    {
      key: "lead",
      header: t("master-data.lead", "Lead"),
      numeric: true,
      render: (row) => t(
        "master-data.lead-time-days-days",
        "{leadTimeDays} days",
        { leadTimeDays: row.lead_time_days },
      ),
    },
    {
      key: "tracking",
      header: t("master-data.tracking", "Tracking"),
      render: (row) => trackingLabel(row),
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
            to="/inventory/products/$productId"
            params={{ productId: row.id }}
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

  const filterActive =
    applied.search !== "" ||
    applied.categoryCode !== "" ||
    applied.typeCode !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title={t("common.products", "Products")}
        subtitle={t(
          "master-data.sku-uom-tracking-retail-and-weighted-average",
          "SKU · UOM · Tracking · Retail and weighted average cost",
        )}
        breadcrumbs={[{ label: t("common.inventory", "Inventory") }, { label: t("common.products", "Products") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/inventory/products/new">
              {t("master-data.new-product", "New product")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="product-list-read-only">
              {t(
                "master-data.read-only-catalog-product-edit-required",
                "Read only · catalog:product:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="products-title">
        <PanelHead
          title={t("master-data.product-master", "Product master")}
          id="products-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.product-filters", "Product filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              categoryCode: categoryInput,
              typeCode: typeInput,
              isActive: statusValue(statusInput),
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="product-search">{t("common.search", "Search")}</label>
            <Input
              id="product-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("master-data.search-sku-or-product", "Search SKU or product")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-category">{t("common.category", "Category")}</label>
            <Select
              id="product-category"
              value={categoryInput}
              onChange={(event) => setCategoryInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {(categoriesQuery.data?.data ?? []).map((category) => (
                <option key={category.code} value={category.code}>
                  {category.code} · {category.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="product-type">{t("common.type", "Type")}</label>
            <Select
              id="product-type"
              value={typeInput}
              onChange={(event) => setTypeInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {(productTypesQuery.data?.data ?? []).map((productType) => (
                <option key={productType.code} value={productType.code}>
                  {productType.code} · {productType.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="product-status">{t("common.status", "Status")}</label>
            <Select
              id="product-status"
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
                setCategoryInput("");
                setTypeInput("");
                setStatusInput("all");
                setApplied({
                  search: "",
                  categoryCode: "",
                  typeCode: "",
                  isActive: undefined,
                });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("master-data.loading-products", "Loading products")}</strong>
            {t("master-data.reading-the-product-master", "Reading the product master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded."),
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
              "master-data.products-with-sku-description-category-type-unit",
              "Products with SKU, description, category, type, unit of measure, retail price, weighted average cost, lead time, tracking and active status.",
            )}
            emptyTitle={filterActive ? t("master-data.no-matching-products", "No matching products") : t("common.no-products", "No products")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("master-data.no-products-have-been-created-yet", "No products have been created yet.")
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
              unit={t("master-data.products", "products")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-product", "Deactivate product")}
        description={
          pendingDeactivate
            ? t(
              "master-data.sku-description-stock-and-history-remain-new",
              "{sku} · {description}. Stock and history remain; new lines are blocked.",
              { sku: pendingDeactivate.sku, description: pendingDeactivate.description },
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
