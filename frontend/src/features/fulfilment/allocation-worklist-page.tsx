import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import {
  compareDecimalStrings,
  sumDecimalStrings,
} from "@/features/ledger/format";
import { isUnauthenticated } from "@/features/sales/errors";
import type { SalesOrderListOut } from "@/features/sales/api";
import { SalesOrderBulkActions } from "@/features/sales/bulk-actions";
import {
  salesOrderQueryOptions,
  salesOrdersQueryOptions,
} from "@/features/sales/queries";
import { statusLabel, statusTone } from "@/features/sales/constants";
import { t } from "@/lib/labels";
import { lineShortfall } from "./constants";
import { apiErrorMessage } from "./errors";

/**
 * Allocation worklist (feature 16): sales orders at Acknowledged (30)
 * or Allocated (40) awaiting allocation or shipment. There is no
 * global allocation endpoint, so the worklist lists those orders and
 * each row opens the per-order allocation screen. Allocation reserves
 * stock only; it is never a stock movement.
 */
export interface AllocationWorklistPageProps {
  canAllocate: boolean;
  canCreateShipments: boolean;
}

export function AllocationWorklistPage({
  canAllocate,
  canCreateShipments,
}: AllocationWorklistPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const acknowledgedQuery = useQuery(
    salesOrdersQueryOptions({ status: 30, pageSize: 100 }),
  );
  const allocatedQuery = useQuery(
    salesOrdersQueryOptions({ status: 40, pageSize: 100 }),
  );

  const rows = useMemo(() => {
    const merged = [
      ...(acknowledgedQuery.data?.data ?? []),
      ...(allocatedQuery.data?.data ?? []),
    ];
    merged.sort((a, b) => {
      const reqA = a.required_date ?? "9999-12-31";
      const reqB = b.required_date ?? "9999-12-31";
      if (reqA !== reqB) return reqA.localeCompare(reqB);
      return a.document_number.localeCompare(b.document_number);
    });
    const needle = search.trim().toLowerCase();
    if (!needle) return merged;
    return merged.filter((row) =>
      `${row.document_number} ${row.customer_name ?? ""} ${row.customer_code ?? ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [
    acknowledgedQuery.data?.data,
    allocatedQuery.data?.data,
    search,
  ]);

  const isPending = acknowledgedQuery.isPending || allocatedQuery.isPending;
  const firstError = acknowledgedQuery.error ?? allocatedQuery.error;

  // The order list payload carries headers and totals only, so each visible
  // row's detail is fetched to show its order-level shortfall without opening
  // the order (feature 46 slice 1). Results are cached per order; a failed
  // detail query shows no indicator and no error.
  const detailQueries = useQueries({
    queries: rows.map((row) => ({
      ...salesOrderQueryOptions(row.id),
      staleTime: 60_000,
      retry: false,
    })),
  });

  const shortfallByOrderId = useMemo(() => {
    const map = new Map<string, string>();
    rows.forEach((row, index) => {
      const detail = detailQueries[index]?.data?.data;
      if (!detail) return;
      const total = sumDecimalStrings(
        (detail.lines ?? [])
          .map((line) => lineShortfall(line))
          .filter((value) => compareDecimalStrings(value, "0") > 0),
      );
      if (compareDecimalStrings(total, "0") > 0) {
        map.set(row.id, total);
      }
    });
    return map;
  }, [rows, detailQueries]);

  const columns: DataTableColumn<SalesOrderListOut>[] = [
    {
      key: "documentNumber",
      header: t("fulfilment.so", "SO #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) =>
        row.customer_name ? (
          <span>
            {row.customer_name}
            {row.customer_code ? (
              <span className="cell-sub"> · {row.customer_code}</span>
            ) : null}
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "required",
      header: t("common.required", "Required"),
      render: (row) => row.required_date ?? "—",
    },
    {
      key: "shortfall",
      header: t("fulfilment.shortfall", "Shortfall"),
      render: (row) => {
        const shortfall = shortfallByOrderId.get(row.id);
        if (!shortfall) return "—";
        const unit =
          compareDecimalStrings(shortfall, "1") === 0 ? t("fulfilment.unit", "unit") : t("fulfilment.units", "units");
        return (
          <span data-testid={`worklist-shortfall-${row.id}`}>
            <StatusPill tone="danger">
              {t(
                "fulfilment.short-shortfall-unit",
                "Short {shortfall} {unit}",
                { shortfall: formatQuantity(shortfall), unit },
              )}
            </StatusPill>
          </span>
        );
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={statusTone(row.status)}>
          {statusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/allocations/$salesOrderId"
          params={{ salesOrderId: row.id }}
          aria-label={t(
            "fulfilment.open-allocations-for-document-number",
            "Open allocations for {documentNumber}",
            { documentNumber: row.document_number },
          )}
        >
          {t("common.allocations", "Allocations")}
        </Link>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("common.allocations", "Allocations")}
        subtitle={t(
          "fulfilment.acknowledged-orders-awaiting-allocation-reservation-only",
          "Acknowledged orders awaiting allocation · Reservation only",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("common.allocations", "Allocations") }]}
      />
      <Panel aria-labelledby="allocation-worklist-title">
        <PanelHead
          title={t("fulfilment.allocation-worklist", "Allocation worklist")}
          id="allocation-worklist-title"
          meta={isPending ? t("common.loading", "Loading") : t("fulfilment.rows-orders", "{rows} orders", { rows: rows.length })}
        />
        <form
          className="filter-bar"
          aria-label={t("fulfilment.allocation-worklist-filters", "Allocation worklist filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(searchInput.trim());
            setSelectedIds([]);
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="allocation-list-search">
              {t("fulfilment.search-allocation-worklist", "Search allocation worklist")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                ==&gt;
              </span>
              <Input
                id="allocation-list-search"
                type="search"
                placeholder={t("fulfilment.search-so-customer", "Search SO / customer")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setSelectedIds([]);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        <SalesOrderBulkActions
          selectedIds={selectedIds}
          onClearSelection={() => setSelectedIds([])}
          canAcknowledge={false}
          canAllocate={canAllocate}
          canCreateShipments={canCreateShipments}
        />
        {isPending ? (
          <div className="empty-state">
            <strong>{t("fulfilment.loading-allocations", "Loading allocations")}</strong>
            {t(
              "fulfilment.reading-acknowledged-and-allocated-orders",
              "Reading acknowledged and allocated orders.",
            )}
          </div>
        ) : firstError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                firstError,
                t(
                  "fulfilment.the-allocation-worklist-could-not-be-loaded",
                  "The allocation worklist could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void acknowledgedQuery.refetch();
                  void allocatedQuery.refetch();
                }}
              >
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(firstError) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption={t(
              "fulfilment.acknowledged-and-allocated-sales-orders-awaiting-allocation",
              "Acknowledged and allocated sales orders awaiting allocation, with customer, warehouse, required date and status.",
            )}
            emptyTitle={search ? t("fulfilment.no-matching-orders", "No matching orders") : t("fulfilment.no-orders-awaiting-allocation", "No orders awaiting allocation")}
            emptyMessage={
              search
                ? t("fulfilment.no-matches-for-the-current-search", "No matches for the current search.")
                : t(
                  "fulfilment.no-acknowledged-or-allocated-orders-are-waiting",
                  "No acknowledged or allocated orders are waiting.",
                )
            }
            selectable={canAllocate || canCreateShipments}
            selectedKeys={selectedIds}
            onSelectionChange={setSelectedIds}
          />
        )}
      </Panel>
    </>
  );
}
