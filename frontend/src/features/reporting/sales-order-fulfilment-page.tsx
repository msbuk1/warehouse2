import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import { statusLabel } from "@/features/sales/constants";
import { t } from "@/lib/labels";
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
      header: t("common.sales-order", "Sales order"),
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
      header: t("common.customer", "Customer"),
      render: (row) =>
        row.customer_name
          ? `${row.customer_code ?? ""} · ${row.customer_name}`
          : "—",
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => <StatusPill>{statusLabel(row.status)}</StatusPill>,
    },
    {
      key: "lines",
      header: t("common.lines", "Lines"),
      numeric: true,
      render: (row) => String(row.line_count),
    },
    { key: "ordered", header: t("common.ordered", "Ordered"), numeric: true, render: qty("qty_ordered") },
    { key: "allocated", header: t("common.allocated", "Allocated"), numeric: true, render: qty("qty_allocated") },
    { key: "fulfilled", header: t("reporting.fulfilled", "Fulfilled"), numeric: true, render: qty("qty_fulfilled") },
    { key: "open", header: t("common.open", "Open"), numeric: true, render: qty("qty_open") },
    { key: "backordered", header: t("reporting.backordered", "Backordered"), numeric: true, render: qty("backordered_qty") },
  ];

  return (
    <ReportShell
      title={t("reporting.sales-order-fulfilment", "Sales order fulfilment")}
      subtitle={t(
        "reporting.ordered-allocated-fulfilled-open-backordered",
        "Ordered · Allocated · Fulfilled · Open · Backordered",
      )}
      printSummary={
        data ? t("reporting.total-sales-orders", "{total} sales orders", { total: data.pagination.total }) : t("common.loading", "Loading")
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
        <Panel aria-label={t("reporting.sales-order-fulfilment-parameters", "Sales order fulfilment parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.sales-order-fulfilment-parameters", "Sales order fulfilment parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <NumberField
              id="so-status-code"
              label={t("reporting.status-code", "Status code")}
              value={statusInput}
              placeholder={t("reporting.any", "Any")}
              onChange={setStatusInput}
            />
            <CustomerSelect
              id="so-fulfilment-customer"
              label={t("common.customer", "Customer")}
              value={customerInput}
              onChange={setCustomerInput}
            />
            <WarehouseSelect
              id="so-fulfilment-warehouse"
              label={t("common.warehouse", "Warehouse")}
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
          title={t("reporting.sales-order-fulfilment", "Sales order fulfilment")}
          id="so-fulfilment-title"
          meta={data ? t("reporting.total-orders", "{total} orders", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-sales-orders", "Reading sales orders.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-sales-order-fulfilment-report-could-not",
              "The sales order fulfilment report could not be loaded.",
            )}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.sales_order_id}
              caption={t(
                "reporting.sales-order-fulfilment-with-customer-warehouse-status",
                "Sales order fulfilment with customer, warehouse, status, line count and ordered, allocated, fulfilled, open and backordered quantities.",
              )}
              emptyTitle={t("reporting.no-sales-orders", "No sales orders")}
              emptyMessage={t(
                "reporting.no-sales-orders-for-the-current-filters",
                "No sales orders for the current filters.",
              )}
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit={t("reporting.orders", "orders")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
