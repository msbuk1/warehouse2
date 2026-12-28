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
      showToast("Customer prices deactivated. Order lines keep their prices.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The customer prices could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<PriceListOut>[] = [
    {
      key: "customer",
      header: "Customer",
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
      header: "Structure",
      render: (row) => row.name,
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
      key: "ranges",
      header: "Ranges / periods",
      render: (row) => (
        <div className="price-list-period-list">
          <span className="price-list-period-count">
            {priceListRangeCount(row)} range
            {priceListRangeCount(row) === 1 ? "" : "s"}
          </span>
          {row.ranges.length === 0 ? (
            <span className="price-list-period">No effective ranges</span>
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
      header: "Products",
      numeric: true,
      render: (row) => priceListProductCount(row),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/customer-prices/$customerPriceId"
            params={{ customerPriceId: row.id }}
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
        title="Customer prices"
        subtitle="Customer price structures · Effective ranges · Bulk maintenance"
        breadcrumbs={[{ label: "Sales" }, { label: "Customer prices" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/customer-prices/new">
              New customer prices
            </Link>
          ) : (
            <span
              className="cell-sub"
              data-testid="customer-price-list-read-only"
            >
              Read only · sales:pricing:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="customer-prices-title">
        <PanelHead
          title="Customer price master"
          id="customer-prices-title"
          meta={
            query.data ? `${query.data.pagination.total} structures` : "Loading"
          }
        />
        <form
          className="filter-bar"
          aria-label="Customer price filters"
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
            <label htmlFor="customer-price-search">Search</label>
            <Input
              id="customer-price-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search customer or structure name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="customer-price-status">Status</label>
            <Select
              id="customer-price-status"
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
            <strong>Loading customer prices</strong>
            Reading the customer price master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The customer price list could not be loaded.",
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
            caption="Customer price structures with customer, structure name, active status, effective ranges, product count and actions."
            emptyTitle={
              filterActive ? "No matching structures" : "No customer prices"
            }
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No customer price structures have been created yet."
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
              unit="structures"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate customer prices"
        description={
          pendingDeactivate
            ? `${priceListCustomerLabel(pendingDeactivate)} · ${pendingDeactivate.name}. Order lines keep their prices.`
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
