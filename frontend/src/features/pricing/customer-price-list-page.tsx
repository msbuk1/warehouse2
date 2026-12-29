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
import { t, tn } from "@/lib/labels";
import {
  deactivatePriceList,
  priceListCustomerLabel,
  priceListProductCount,
  priceListRangeCount,
  rangePeriodLabel,
  type PriceListOut,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  invalidatePriceListQueries,
  priceListsQueryOptions,
} from "./queries";

export interface CustomerPriceListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function CustomerPriceListPage({ canEdit }: CustomerPriceListPageProps) {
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
    useState<PriceListOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    priceListsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
      kind: "CUSTOMER",
    }),
  );

  const deactivate = useMutation({
    mutationFn: (row: PriceListOut) => deactivatePriceList(row.id),
    onSuccess: () => {
      invalidatePriceListQueries(queryClient);
      showToast(t(
        "pricing.customer-prices-deactivated-order-lines-keep-their",
        "Customer prices deactivated. Order lines keep their prices.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "pricing.the-customer-prices-could-not-be-deactivated",
          "The customer prices could not be deactivated.",
        )),
      );
    },
  });

  const columns: DataTableColumn<PriceListOut>[] = [
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/customer-prices/$customerPriceId"
          params={{ customerPriceId: row.id }}
        >
          {priceListCustomerLabel(row)}
        </Link>
      ),
    },
    {
      key: "name",
      header: t("pricing.structure", "Structure"),
      render: (row) => row.name,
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
      key: "ranges",
      header: t("pricing.ranges-periods", "Ranges / periods"),
      render: (row) => (
        <div className="price-list-period-list">
          <span className="price-list-period-count">
            {tn("pricing.count-ranges", priceListRangeCount(row), { one: "{count} range", other: "{count} ranges" })}
          </span>
          {row.ranges.length === 0 ? (
            <span className="price-list-period">{t("pricing.no-effective-ranges", "No effective ranges")}</span>
          ) : (
            row.ranges.map((range, index) => (
              <span
                key={range.id || index}
                className="price-list-period"
              >
                {rangePeriodLabel(range.valid_from, range.valid_to)}
              </span>
            ))
          )}
        </div>
      ),
    },
    {
      key: "products",
      header: t("common.products", "Products"),
      numeric: true,
      render: (row) => priceListProductCount(row),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/customer-prices/$customerPriceId"
            params={{ customerPriceId: row.id }}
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
        title={t("pricing.customer-prices", "Customer prices")}
        subtitle={t(
          "pricing.customer-price-structures-effective-ranges-bulk-maintenance",
          "Customer price structures · Effective ranges · Bulk maintenance",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("pricing.customer-prices", "Customer prices") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/customer-prices/new">
              {t("pricing.new-customer-prices", "New customer prices")}
            </Link>
          ) : (
            <span
              className="cell-sub"
              data-testid="customer-price-list-read-only"
            >
              {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
            </span>
          )
        }
      />
      <Panel aria-labelledby="customer-prices-title">
        <PanelHead
          title={t("pricing.customer-price-master", "Customer price master")}
          id="customer-prices-title"
          meta={
            query.data ? t("pricing.total-structures", "{total} structures", { total: query.data.pagination.total }) : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          aria-label={t("pricing.customer-price-filters", "Customer price filters")}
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
            <label htmlFor="customer-price-search">{t("common.search", "Search")}</label>
            <Input
              id="customer-price-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("pricing.search-customer-or-structure-name", "Search customer or structure name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="customer-price-status">{t("common.status", "Status")}</label>
            <Select
              id="customer-price-status"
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
            <strong>{t("pricing.loading-customer-prices", "Loading customer prices")}</strong>
            {t("pricing.reading-the-customer-price-master", "Reading the customer price master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "pricing.the-customer-price-list-could-not-be",
                  "The customer price list could not be loaded.",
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
              "pricing.customer-price-structures-with-customer-structure-name",
              "Customer price structures with customer, structure name, active status, effective ranges, product count and actions.",
            )}
            emptyTitle={
              filterActive ? t("pricing.no-matching-structures", "No matching structures") : t("pricing.no-customer-prices", "No customer prices")
            }
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "pricing.no-customer-price-structures-have-been-created",
                  "No customer price structures have been created yet.",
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
              unit={t("pricing.structures", "structures")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("pricing.deactivate-customer-prices", "Deactivate customer prices")}
        description={
          pendingDeactivate
            ? t(
              "pricing.pending-deactivate-pending-deactivate2-order-lines-keep-thei",
              "{pendingDeactivate} · {pendingDeactivate2}. Order lines keep their prices.",
              { pendingDeactivate: priceListCustomerLabel(pendingDeactivate), pendingDeactivate2: pendingDeactivate.name },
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
