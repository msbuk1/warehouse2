import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import type { SalesOrderFulfilmentRowOut } from "./api";
import { CustomerSelect, WarehouseSelect } from "./filter-selects";
import { cleanExportParams } from "./format";
import {
  NumberField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { salesOrderFulfilmentQueryOptions } from "./queries";

export interface SalesOrderFulfilmentSearch {
  /** "" means any status; otherwise the numeric status code. */
  status: string;
  customerId: string;
  warehouseId: string;
  page: number;
}

const PAGE_SIZE = 20;

function parseStatus(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function SalesOrderFulfilmentPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<SalesOrderFulfilmentSearch>) {
  const [statusInput, setStatusInput] = useState(search.status);
  const [customerInput, setCustomerInput] = useState(search.customerId);
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);

  const query = useQuery(
    salesOrderFulfilmentQueryOptions({
      status: parseStatus(search.status),
      customerId: search.customerId || undefined,
      warehouseId: search.warehouseId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({
      status: statusInput,
      customerId: customerInput,
      warehouseId: warehouseInput,
      page: 1,
    });
  const reset = () => {
    setStatusInput("");
    setCustomerInput("");
    setWarehouseInput("");
    onSearchChange({ status: "", customerId: "", warehouseId: "", page: 1 });
  };

  const qty =
    (key: "qty_ordered" | "qty_allocated" | "qty_fulfilled" | "qty_open" | "backordered_qty") =>
    (row: SalesOrderFulfilmentRowOut) =>
      formatQuantity(row[key]);

  const columns: DataTableColumn<SalesOrderFulfilmentRowOut>[] = [
    {
      key: "document",
      header: "SALES ORDER",
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/sales-orders/$salesOrderId"
          params={{ salesOrderId: row.sales_order_id }}
        >
          <span className="sku">{row.document_number}</span>
        </Link>
      ),
    },
    {
      key: "customer",
      header: "CUSTOMER",
      render: (row) =>
        row.customer_name
          ? `${row.customer_code ?? ""} · ${row.customer_name}`
          : "—",
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => <StatusPill>{row.status_label}</StatusPill>,
    },
    {
      key: "lines",
      header: "LINES",
      numeric: true,
      render: (row) => String(row.line_count),
    },
    { key: "ordered", header: "ORDERED", numeric: true, render: qty("qty_ordered") },
    { key: "allocated", header: "ALLOCATED", numeric: true, render: qty("qty_allocated") },
    { key: "fulfilled", header: "FULFILLED", numeric: true, render: qty("qty_fulfilled") },
    { key: "open", header: "OPEN", numeric: true, render: qty("qty_open") },
    { key: "backordered", header: "BACKORDERED", numeric: true, render: qty("backordered_qty") },
  ];

  return (
    <ReportShell
      title="SALES ORDER FULFILMENT"
      subtitle="ORDERED · ALLOCATED · FULFILLED · OPEN · BACKORDERED"
      printSummary={
        data ? `${data.pagination.total} SALES ORDERS` : "LOADING"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "sales_order_fulfilment",
              params: cleanExportParams({
                status: parseStatus(search.status),
                customer_id: search.customerId,
                warehouse_id: search.warehouseId,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Sales order fulfilment parameters">
          <form
            className="filter-bar"
            aria-label="Sales order fulfilment parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <NumberField
              id="so-status-code"
              label="STATUS CODE"
              value={statusInput}
              placeholder="ANY"
              onChange={setStatusInput}
            />
            <CustomerSelect
              id="so-fulfilment-customer"
              label="CUSTOMER"
              value={customerInput}
              onChange={setCustomerInput}
            />
            <WarehouseSelect
              id="so-fulfilment-warehouse"
              label="WAREHOUSE"
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="so-fulfilment-title">
        <PanelHead
          title="SALES ORDER FULFILMENT"
          id="so-fulfilment-title"
          meta={data ? `${data.pagination.total} ORDERS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING SALES ORDERS." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE SALES ORDER FULFILMENT REPORT COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.sales_order_id}
              caption="Sales order fulfilment with customer, warehouse, status, line count and ordered, allocated, fulfilled, open and backordered quantities."
              emptyTitle="NO SALES ORDERS"
              emptyMessage="NO SALES ORDERS FOR THE CURRENT FILTERS."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="ORDERS"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
