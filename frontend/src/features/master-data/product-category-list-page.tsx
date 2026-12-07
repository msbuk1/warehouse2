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
      deactivateProductCategory(category.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-categories"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-category"],
      });
      showToast("PRODUCT CATEGORY DEACTIVATED. PRODUCTS KEEP THEIR LINK.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRODUCT CATEGORY COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<ProductCategoryRecord>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/product-categories/$categoryId"
          params={{ categoryId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (row) => row.description ?? "—",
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
            to="/master-data/product-categories/$categoryId"
            params={{ categoryId: row.id }}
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

  const filterActive = applied.search !== "" || applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="PRODUCT CATEGORIES"
        subtitle="CODES · NAMES · DISCOUNT RESOLUTION KEYS"
        breadcrumbs={[
          { label: "MASTER DATA" },
          { label: "PRODUCT CATEGORIES" },
        ]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/product-categories/new"
            >
              [ NEW CATEGORY ]
            </Link>
          ) : (
            <span
              className="cell-sub"
              data-testid="product-category-list-read-only"
            >
              READ ONLY · catalog:product:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="product-categories-title">
        <PanelHead
          title="CATEGORY MASTER"
          id="product-categories-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Product category filters"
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
            <label htmlFor="product-category-search">SEARCH</label>
            <Input
              id="product-category-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CODE, NAME OR DESCRIPTION"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-category-status">STATUS</label>
            <Select
              id="product-category-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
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
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING PRODUCT CATEGORIES</strong>
            READING THE CATEGORY MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE PRODUCT CATEGORY LIST COULD NOT BE LOADED.",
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
            caption="Product categories with code, name, description and active status."
            emptyTitle={
              filterActive
                ? "NO MATCHING PRODUCT CATEGORIES"
                : "NO PRODUCT CATEGORIES"
            }
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO PRODUCT CATEGORIES HAVE BEEN CREATED YET."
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
              unit="CATEGORIES"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE PRODUCT CATEGORY"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. PRODUCTS KEEP THEIR LINK; NEW RECORDS CANNOT PICK IT.`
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
