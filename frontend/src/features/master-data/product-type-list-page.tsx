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
import type { ProductTypeRecord } from "@/lib/api/catalog";
import { deactivateProductType } from "@/lib/api/catalog";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";
import { productTypesQueryOptions } from "@/features/master-data/queries";

export interface ProductTypeListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function ProductTypeListPage({ canEdit }: ProductTypeListPageProps) {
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
    useState<ProductTypeRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    productTypesQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );

  const deactivate = useMutation({
    mutationFn: (productType: ProductTypeRecord) =>
      deactivateProductType(productType.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-types"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-type"],
      });
      showToast("Product type deactivated. Products keep their link.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The product type could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<ProductTypeRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/product-types/$typeId"
          params={{ typeId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "refrigeration",
      header: "Refrigeration",
      render: (row) =>
        row.requires_refrigeration ? "Yes" : "No",
    },
    {
      key: "active",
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
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/product-types/$typeId"
            params={{ typeId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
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
              Deactivate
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
        title="Product types"
        subtitle="Codes · Names · Refrigeration requirement"
        breadcrumbs={[{ label: "Master data" }, { label: "Product types" }]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/product-types/new"
            >
              New type
            </Link>
          ) : (
            <span className="cell-sub" data-testid="product-type-list-read-only">
              Read only · catalog:product:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="product-types-title">
        <PanelHead
          title="Type master"
          id="product-types-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Product type filters"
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
            <label htmlFor="product-type-search">Search</label>
            <Input
              id="product-type-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code or name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-type-status">Status</label>
            <Select
              id="product-type-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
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
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading product types</strong>
            Reading the type master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The product type list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Product types with code, name, refrigeration requirement and active status."
            emptyTitle={
              filterActive ? "No matching product types" : "No product types"
            }
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No product types have been created yet."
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
              unit="types"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate product type"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. Products keep their link; new records cannot pick it.`
            : undefined
        }
        confirmLabel="Deactivate"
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
