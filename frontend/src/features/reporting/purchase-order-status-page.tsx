import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import { formatReceivedPercent } from "@/features/purchasing/schemas";
import type { PurchaseOrderStatusRowOut } from "./api";
import { SupplierSelect, WarehouseSelect } from "./filter-selects";
import { cleanExportParams } from "./format";
import {
  NumberField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { purchaseOrderStatusQueryOptions } from "./queries";

export interface PurchaseOrderStatusSearch {
  /** "" means any status; otherwise the numeric status code. */
  status: string;
  supplierId: string;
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

export function PurchaseOrderStatusPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<PurchaseOrderStatusSearch>) {
  const [statusInput, setStatusInput] = useState(search.status);
  const [supplierInput, setSupplierInput] = useState(search.supplierId);
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);

  const query = useQuery(
    purchaseOrderStatusQueryOptions({
      status: parseStatus(search.status),
      supplierId: search.supplierId || undefined,
      warehouseId: search.warehouseId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({
      status: statusInput,
      supplierId: supplierInput,
      warehouseId: warehouseInput,
      page: 1,
    });
  const reset = () => {
    setStatusInput("");
    setSupplierInput("");
    setWarehouseInput("");
    onSearchChange({ status: "", supplierId: "", warehouseId: "", page: 1 });
  };

  const columns: DataTableColumn<PurchaseOrderStatusRowOut>[] = [
    {
      key: "document",
      header: "Purchase order",
      render: (row) => (
        <Link
          className="row-link"
          to="/purchasing/purchase-orders/$purchaseOrderId"
          params={{ purchaseOrderId: row.purchase_order_id }}
        >
          <span className="sku">{row.document_number}</span>
        </Link>
      ),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) =>
        row.supplier_name
          ? `${row.supplier_code ?? ""} · ${row.supplier_name}`
          : "—",
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "date",
      header: "Order date",
      render: (row) => formatDate(row.order_date),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusPill>{row.status_label}</StatusPill>,
    },
    {
      key: "total",
      header: "Total",
      numeric: true,
      render: (row) => formatMoneyGBP(row.total),
    },
    {
      key: "received",
      header: "Received %",
      numeric: true,
      render: (row) => formatReceivedPercent(row.received_pct).label,
    },
    {
      key: "open",
      header: "Open quantity",
      numeric: true,
      render: (row) => formatQuantity(row.open_quantity_total),
    },
    {
      key: "lines",
      header: "Lines",
      numeric: true,
      render: (row) => String(row.line_count),
    },
  ];

  return (
    <ReportShell
      title="Purchase order status"
      subtitle="Open orders and received progress"
      printSummary={
        data ? `${data.pagination.total} purchase orders` : "Loading"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "purchase_order_status",
              params: cleanExportParams({
                status: parseStatus(search.status),
                supplier_id: search.supplierId,
                warehouse_id: search.warehouseId,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Purchase order status parameters">
          <form
            className="filter-bar"
            aria-label="Purchase order status parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <NumberField
              id="po-status-code"
              label="Status code"
              value={statusInput}
              placeholder="Any"
              onChange={setStatusInput}
            />
            <SupplierSelect
              id="po-status-supplier"
              label="Supplier"
              value={supplierInput}
              onChange={setSupplierInput}
            />
            <WarehouseSelect
              id="po-status-warehouse"
              label="Warehouse"
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="po-status-title">
        <PanelHead
          title="Purchase order status"
          id="po-status-title"
          meta={data ? `${data.pagination.total} orders` : "Loading"}
        />
        {query.isPending ? (
          <ReportLoading label="Reading purchase orders." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="The purchase order status report could not be loaded."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.purchase_order_id}
              caption="Purchase order status with supplier, warehouse, order date, status, total, received percent, open quantity and line count."
              emptyTitle="No purchase orders"
              emptyMessage="No purchase orders for the current filters."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="orders"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
