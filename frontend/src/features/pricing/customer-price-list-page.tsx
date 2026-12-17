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
      showToast("CUSTOMER PRICES DEACTIVATED. ORDER LINES KEEP THEIR PRICES.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE CUSTOMER PRICES COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<PriceListOut>[] = [
    {
      key: "customer",
      header: "CUSTOMER",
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
      header: "STRUCTURE",
      render: (row) => row.name,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "ranges",
      header: "RANGES / PERIODS",
      render: (row) => (
        <div className="price-list-period-list">
          <span className="price-list-period-count">
            {priceListRangeCount(row)} RANGE
            {priceListRangeCount(row) === 1 ? "" : "S"}
          </span>
          {row.ranges.length === 0 ? (
            <span className="price-list-period">NO EFFECTIVE RANGES</span>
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
      header: "PRODUCTS",
      numeric: true,
      render: (row) => priceListProductCount(row),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/customer-prices/$customerPriceId"
            params={{ customerPriceId: row.id }}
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
        title="CUSTOMER PRICES"
        subtitle="CUSTOMER PRICE STRUCTURES · EFFECTIVE RANGES · BULK MAINTENANCE"
        breadcrumbs={[{ label: "SALES" }, { label: "CUSTOMER PRICES" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/sales/customer-prices/new">
              [ NEW CUSTOMER PRICES ]
            </Link>
          ) : (
            <span
              className="cell-sub"
              data-testid="customer-price-list-read-only"
            >
              READ ONLY · sales:pricing:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="customer-prices-title">
        <PanelHead
          title="CUSTOMER PRICE MASTER"
          id="customer-prices-title"
          meta={
            query.data ? `${query.data.pagination.total} STRUCTURES` : "LOADING"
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
            <label htmlFor="customer-price-search">SEARCH</label>
            <Input
              id="customer-price-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CUSTOMER OR STRUCTURE NAME"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="customer-price-status">STATUS</label>
            <Select
              id="customer-price-status"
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
            <strong>LOADING CUSTOMER PRICES</strong>
            READING THE CUSTOMER PRICE MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE CUSTOMER PRICE LIST COULD NOT BE LOADED.",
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
            caption="Customer price structures with customer, structure name, active status, effective ranges, product count and actions."
            emptyTitle={
              filterActive ? "NO MATCHING STRUCTURES" : "NO CUSTOMER PRICES"
            }
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO CUSTOMER PRICE STRUCTURES HAVE BEEN CREATED YET."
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
              unit="STRUCTURES"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE CUSTOMER PRICES"
        description={
          pendingDeactivate
            ? `${priceListCustomerLabel(pendingDeactivate)} · ${pendingDeactivate.name}. ORDER LINES KEEP THEIR PRICES.`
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
