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
import { t } from "@/lib/labels";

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
      deactivateProductType(productType.code),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-types"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-type"],
      });
      showToast(t(
        "master-data.product-type-deactivated-products-keep-their-link",
        "Product type deactivated. Products keep their link.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-product-type-could-not-be-deactivated",
          "The product type could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<ProductTypeRecord>[] = [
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
          to="/master-data/product-types/$typeCode"
          params={{ typeCode: row.code }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "refrigeration",
      header: t("master-data.refrigeration", "Refrigeration"),
      render: (row) =>
        row.requires_refrigeration ? t("common.yes", "Yes") : t("common.no", "No"),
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
            to="/master-data/product-types/$typeCode"
            params={{ typeCode: row.code }}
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
        title={t("master-data.product-types", "Product types")}
        subtitle={t(
          "master-data.codes-names-refrigeration-requirement",
          "Codes · Names · Refrigeration requirement",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("master-data.product-types", "Product types") }]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/product-types/new"
            >
              {t("master-data.new-type", "New type")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="product-type-list-read-only">
              {t(
                "master-data.read-only-catalog-product-edit-required",
                "Read only · catalog:product:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="product-types-title">
        <PanelHead
          title={t("master-data.type-master", "Type master")}
          id="product-types-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.product-type-filters", "Product type filters")}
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
            <label htmlFor="product-type-search">{t("common.search", "Search")}</label>
            <Input
              id="product-type-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="product-type-status">{t("common.status", "Status")}</label>
            <Select
              id="product-type-status"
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
            <strong>{t("master-data.loading-product-types", "Loading product types")}</strong>
            {t("master-data.reading-the-type-master", "Reading the type master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "master-data.the-product-type-list-could-not-be",
                  "The product type list could not be loaded.",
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
              "master-data.product-types-with-code-name-refrigeration-requirement-2",
              "Product types with code, name, refrigeration requirement and active status.",
            )}
            emptyTitle={
              filterActive ? t("master-data.no-matching-product-types", "No matching product types") : t("master-data.no-product-types", "No product types")
            }
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "master-data.no-product-types-have-been-created-yet",
                  "No product types have been created yet.",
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
              unit={t("master-data.types", "types")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-product-type", "Deactivate product type")}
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
