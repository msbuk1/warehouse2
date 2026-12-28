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
      header: "SO #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: "CUSTOMER",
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
      header: "WAREHOUSE",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "required",
      header: "REQUIRED",
      render: (row) => row.required_date ?? "—",
    },
    {
      key: "shortfall",
      header: "Shortfall",
      render: (row) => {
        const shortfall = shortfallByOrderId.get(row.id);
        if (!shortfall) return "—";
        const unit =
          compareDecimalStrings(shortfall, "1") === 0 ? "unit" : "units";
        return (
          <span data-testid={`worklist-shortfall-${row.id}`}>
            <StatusPill tone="danger">
              Short {formatQuantity(shortfall)} {unit}
            </StatusPill>
          </span>
        );
      },
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={statusTone(row.status)}>
          {statusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/allocations/$salesOrderId"
          params={{ salesOrderId: row.id }}
          aria-label={`Open allocations for ${row.document_number}`}
        >
          [ ALLOCATIONS ]
        </Link>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="ALLOCATIONS"
        subtitle="ACKNOWLEDGED ORDERS AWAITING ALLOCATION · RESERVATION ONLY"
        breadcrumbs={[{ label: "SALES" }, { label: "ALLOCATIONS" }]}
      />
      <Panel aria-labelledby="allocation-worklist-title">
        <PanelHead
          title="ALLOCATION WORKLIST"
          id="allocation-worklist-title"
          meta={isPending ? "LOADING" : `${rows.length} ORDERS`}
        />
        <form
          className="filter-bar"
          aria-label="Allocation worklist filters"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(searchInput.trim());
            setSelectedIds([]);
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="allocation-list-search">
              Search allocation worklist
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                ==&gt;
              </span>
              <Input
                id="allocation-list-search"
                type="search"
                placeholder="SEARCH SO / CUSTOMER"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setSelectedIds([]);
              }}
            >
              [ RESET ]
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
            <strong>LOADING ALLOCATIONS</strong>
            READING ACKNOWLEDGED AND ALLOCATED ORDERS.
          </div>
        ) : firstError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                firstError,
                "THE ALLOCATION WORKLIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void acknowledgedQuery.refetch();
                  void allocatedQuery.refetch();
                }}
              >
                [ RETRY ]
              </Button>
              {isUnauthenticated(firstError) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption="Acknowledged and allocated sales orders awaiting allocation, with customer, warehouse, required date and status."
            emptyTitle={search ? "NO MATCHING ORDERS" : "NO ORDERS AWAITING ALLOCATION"}
            emptyMessage={
              search
                ? "NO MATCHES FOR THE CURRENT SEARCH."
                : "NO ACKNOWLEDGED OR ALLOCATED ORDERS ARE WAITING."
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
