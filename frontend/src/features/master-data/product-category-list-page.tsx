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
import type { ProductCategoryRecord } from "@/lib/api/catalog";
import { deactivateProductCategory } from "@/lib/api/catalog";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";
import { productCategoriesQueryOptions } from "@/features/master-data/queries";
import { t } from "@/lib/labels";

export interface ProductCategoryListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function ProductCategoryListPage({
  canEdit,
}: ProductCategoryListPageProps) {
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
    useState<ProductCategoryRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    productCategoriesQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (category: ProductCategoryRecord) =>
      deactivateProductCategory(category.code),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-categories"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-category"],
      });
      showToast(t(
        "master-data.product-category-deactivated-products-keep-their-link",
        "Product category deactivated. Products keep their link.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-product-category-could-not-be-deactivated",
          "The product category could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<ProductCategoryRecord>[] = [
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
          to="/master-data/product-categories/$categoryCode"
          params={{ categoryCode: row.code }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => row.description ?? "—",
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
            to="/master-data/product-categories/$categoryCode"
            params={{ categoryCode: row.code }}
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
        title={t("master-data.product-categories", "Product categories")}
        subtitle={t(
          "master-data.codes-names-discount-resolution-keys",
          "Codes · Names · Discount resolution keys",
        )}
        breadcrumbs={[
          { label: t("common.master-data-2", "Master data") },
          { label: t("master-data.product-categories", "Product categories") },
        ]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/product-categories/new"
            >
              {t("master-data.new-category", "New category")}
            </Link>
          ) : (
            <span
              className="cell-sub"
              data-testid="product-category-list-read-only"
            >
              {t(
                "master-data.read-only-catalog-product-edit-required",
                "Read only · catalog:product:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="product-categories-title">
        <PanelHead
          title={t("master-data.category-master", "Category master")}
          id="product-categories-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.product-category-filters", "Product category filters")}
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
            <label htmlFor="product-category-search">{t("common.search", "Search")}</label>
            <Input
              id="product-category-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("master-data.search-code-name-or-description", "Search code, name or description")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-category-status">{t("common.status", "Status")}</label>
            <Select
              id="product-category-status"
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
            <strong>{t("master-data.loading-product-categories", "Loading product categories")}</strong>
            {t("master-data.reading-the-category-master", "Reading the category master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "master-data.the-product-category-list-could-not-be",
                  "The product category list could not be loaded.",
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
            getRowKey={(row) => row.code}
            caption={t(
              "master-data.product-categories-with-code-name-description-and-2",
              "Product categories with code, name, description and active status.",
            )}
            emptyTitle={
              filterActive
                ? t("master-data.no-matching-product-categories", "No matching product categories")
                : t("master-data.no-product-categories", "No product categories")
            }
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "master-data.no-product-categories-have-been-created-yet",
                  "No product categories have been created yet.",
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
              unit={t("master-data.categories", "categories")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-product-category", "Deactivate product category")}
        description={
          pendingDeactivate
            ? t(
              "master-data.pending-deactivate-pending-deactivate2-products-keep-their-l",
              "{pendingDeactivate} · {pendingDeactivate2}. Products keep their link; new records cannot pick it.",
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
