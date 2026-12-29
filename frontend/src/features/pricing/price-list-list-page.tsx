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

export interface PriceListListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function PriceListListPage({ canEdit }: PriceListListPageProps) {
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
      kind: "GENERAL",
    }),
  );

  const deactivate = useMutation({
    mutationFn: (list: PriceListOut) => deactivatePriceList(list.id),
    onSuccess: () => {
      invalidatePriceListQueries(queryClient);
      showToast(t(
        "pricing.price-list-deactivated-order-lines-keep-their",
        "Price list deactivated. Order lines keep their prices.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("pricing.the-price-list-could-not-be-deactivated", "The price list could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<PriceListOut>[] = [
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/price-lists/$priceListId"
          params={{ priceListId: row.id }}
        >
          {row.name}
        </Link>
      ),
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
            to="/sales/price-lists/$priceListId"
            params={{ priceListId: row.id }}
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
        title={t("pricing.price-lists", "Price lists")}
        subtitle={t(
          "pricing.general-price-lists-effective-ranges-bulk-maintenance",
          "General price lists · Effective ranges · Bulk maintenance",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("pricing.price-lists", "Price lists") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/price-lists/new">
              {t("pricing.new-price-list", "New price list")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="price-list-list-read-only">
              {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
            </span>
          )
        }
      />
      <Panel aria-labelledby="price-lists-title">
        <PanelHead
          title={t("pricing.price-list-master", "Price list master")}
          id="price-lists-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("pricing.price-list-filters", "Price list filters")}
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
            <label htmlFor="price-list-search">{t("common.search", "Search")}</label>
            <Input
              id="price-list-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-name", "Search name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="price-list-status">{t("common.status", "Status")}</label>
            <Select
              id="price-list-status"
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
            <strong>{t("pricing.loading-price-lists", "Loading price lists")}</strong>
            {t("pricing.reading-the-price-list-master", "Reading the price list master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("pricing.the-price-list-could-not-be-loaded-2", "The price list could not be loaded."),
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
              "pricing.general-price-lists-with-name-active-status",
              "General price lists with name, active status, effective ranges, product count and actions.",
            )}
            emptyTitle={filterActive ? t("pricing.no-matching-lists", "No matching lists") : t("pricing.no-price-lists", "No price lists")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("pricing.no-price-lists-have-been-created-yet", "No price lists have been created yet.")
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
              unit={t("pricing.lists", "lists")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("pricing.deactivate-price-list", "Deactivate price list")}
        description={
          pendingDeactivate
            ? t("pricing.confirm-deactivate-price-list-in-list", "{name}. Order lines keep their prices; the list no longer resolves for new lines.", { name: pendingDeactivate.name })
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
