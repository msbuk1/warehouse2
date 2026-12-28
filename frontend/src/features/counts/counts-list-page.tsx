import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { formatTimestamp } from "@/features/inventory/format";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import type { StockCountRecord, StockCountStatus } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  STOCK_COUNT_STATUSES,
  scopeSummary,
  stockCountStatusDone,
  stockCountStatusTone,
} from "./format";
import { countsListQueryOptions } from "./queries";

export interface CountsListPageProps {
  canCreate: boolean;
}

const PAGE_SIZE = 20;

interface AppliedFilters {
  warehouseId: string;
  status: StockCountStatus | "";
}

const EMPTY_FILTERS: AppliedFilters = { warehouseId: "", status: "" };

export function CountsListPage({ canCreate }: CountsListPageProps) {
  const [warehouseInput, setWarehouseInput] = useState("");
  const [statusInput, setStatusInput] = useState<StockCountStatus | "">("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    countsListQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      warehouseId: applied.warehouseId || undefined,
      status: applied.status || undefined,
    }),
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () =>
      new Map(
        (warehousesQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [warehousesQuery.data?.data],
  );

  const filterActive = applied.warehouseId !== "" || applied.status !== "";

  const columns: DataTableColumn<StockCountRecord>[] = [
    {
      key: "number",
      header: "Number",
      render: (row) => (
        <Link
          className="row-link"
          to="/inventory/counts/$sessionId"
          params={{ sessionId: row.id }}
        >
          {row.document_number}
        </Link>
      ),
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) =>
        warehouseById.get(row.warehouse_id) ??
        row.warehouse_code ??
        row.warehouse_id.slice(0, 8),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill
          tone={stockCountStatusTone(row.status)}
          done={stockCountStatusDone(row.status)}
        >
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "scope",
      header: "Scope",
      render: (row) => scopeSummary(row),
    },
    {
      key: "snapshot",
      header: "Snapshot",
      render: (row) => formatTimestamp(row.snapshot_at),
    },
    {
      key: "submitted",
      header: "Submitted",
      render: (row) => formatTimestamp(row.submitted_at),
    },
    {
      key: "updated",
      header: "Updated",
      render: (row) => formatTimestamp(row.updated_at),
    },
    {
      key: "lines",
      header: "Lines",
      render: (row) => (
        <span className="cell-sub">
          {row.counted_line_count} counted · {row.blank_line_count} blank
        </span>
      ),
    },
    {
      key: "variance",
      header: "Variance value",
      numeric: true,
      // Server-gated (blind while counting for non-approvers): null shows —.
      render: (row) => formatMoneyGBP(row.variance_value_at_submit),
    },
  ];

  return (
    <>
      <PageHeader
        title="Stock counts"
        subtitle="Count · Submit · Approve · Post the variance"
        breadcrumbs={[{ label: "Inventory" }, { label: "Counts" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/inventory/counts/new">
              New count
            </Link>
          ) : (
            <span className="cell-sub" data-testid="counts-read-only">
              Read only · inventory:count:create required
            </span>
          )
        }
      />
      <Panel aria-labelledby="stock-counts-title">
        <PanelHead
          title="Stock counts"
          id="stock-counts-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Stock count filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ warehouseId: warehouseInput, status: statusInput });
          }}
        >
          <div className="filter-field">
            <label htmlFor="counts-filter-warehouse">Warehouse</label>
            <Select
              id="counts-filter-warehouse"
              aria-label="Warehouse"
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">All</option>
              {(warehousesQuery.data?.data ?? []).map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="counts-filter-status">Status</label>
            <Select
              id="counts-filter-status"
              aria-label="Status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StockCountStatus | "")
              }
            >
              <option value="">All</option>
              {STOCK_COUNT_STATUSES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setWarehouseInput("");
                setStatusInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading stock counts</strong>
            Reading count sessions.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The stock counts could not be loaded.")}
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
            caption="Stock count sessions with number, warehouse, status, scope, snapshot and submitted times and variance value."
            emptyTitle={filterActive ? "No matching counts" : "No stock counts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No stock count has been opened yet."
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
              unit="count sessions"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
