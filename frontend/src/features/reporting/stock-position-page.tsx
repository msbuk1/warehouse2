import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import type { StockPositionRowOut } from "./api";
import { ProductSelect, WarehouseSelect } from "./filter-selects";
import { cleanExportParams } from "./format";
import {
  ParamActions,
  ReportError,
  ReportLoading,
  ToggleField,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { stockPositionQueryOptions } from "./queries";

export interface StockPositionSearch {
  warehouseId: string;
  productId: string;
  belowRop: boolean;
  page: number;
}

const PAGE_SIZE = 20;

export function StockPositionPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<StockPositionSearch>) {
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);
  const [productInput, setProductInput] = useState(search.productId);
  const [belowRopInput, setBelowRopInput] = useState(search.belowRop);

  const query = useQuery(
    stockPositionQueryOptions({
      warehouseId: search.warehouseId || undefined,
      productId: search.productId || undefined,
      belowRop: search.belowRop,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({
      warehouseId: warehouseInput,
      productId: productInput,
      belowRop: belowRopInput,
      page: 1,
    });
  const reset = () => {
    setWarehouseInput("");
    setProductInput("");
    setBelowRopInput(false);
    onSearchChange({
      warehouseId: "",
      productId: "",
      belowRop: false,
      page: 1,
    });
  };

  const qty = (key: keyof StockPositionRowOut) =>
    (row: StockPositionRowOut) => formatQuantity(String(row[key] ?? "—"));

  const columns: DataTableColumn<StockPositionRowOut>[] = [
    {
      key: "product",
      header: "PRODUCT",
      render: (row) => (
        <>
          <span className="sku">{row.product_code}</span>{" "}
          <Link
            className="row-link"
            to="/inventory/stock"
            search={{
              product_id: row.product_id,
              warehouse_id: row.warehouse_id,
            }}
          >
            {row.product_name}
          </Link>
        </>
      ),
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => `${row.warehouse_code} · ${row.warehouse_name}`,
    },
    { key: "sellable", header: "SELLABLE ON HAND", numeric: true, render: qty("sellable_on_hand") },
    { key: "allocated", header: "ALLOCATED", numeric: true, render: qty("allocated") },
    { key: "available", header: "AVAILABLE", numeric: true, render: qty("available") },
    { key: "backordered", header: "BACKORDERED", numeric: true, render: qty("backordered") },
    { key: "committed", header: "COMMITTED", numeric: true, render: qty("committed") },
    { key: "on_order", header: "ON ORDER", numeric: true, render: qty("on_order") },
    { key: "position", header: "INVENTORY POSITION", numeric: true, render: qty("inventory_position") },
    { key: "projected", header: "PROJECTED", numeric: true, render: qty("projected") },
    {
      key: "rop",
      header: "EFFECTIVE ROP",
      numeric: true,
      render: (row) =>
        row.effective_reorder_point === null
          ? "—"
          : formatQuantity(row.effective_reorder_point),
    },
    {
      key: "flags",
      header: "ROP FLAGS",
      render: (row) =>
        row.rop_flags.length > 0 ? (
          <span className="row-flags">
            {row.rop_flags.map((flag) => (
              <StatusPill key={flag} tone="muted">
                {flag.replaceAll("_", " ")}
              </StatusPill>
            ))}
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "below",
      header: "BELOW ROP",
      render: (row) =>
        row.below_rop ? <StatusPill tone="warning">BELOW ROP</StatusPill> : "—",
    },
  ];

  return (
    <ReportShell
      title="STOCK POSITION"
      subtitle="ON HAND · ALLOCATED · AVAILABLE · ON ORDER · PROJECTED"
      printSummary={
        data
          ? `${data.pagination.total} PRODUCT-WAREHOUSE ROWS${search.belowRop ? " · BELOW ROP ONLY" : ""}`
          : "LOADING"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "stock_position",
              params: cleanExportParams({
                warehouse_id: search.warehouseId,
                product_id: search.productId,
                below_rop: search.belowRop,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Stock position parameters">
          <form
            className="filter-bar"
            aria-label="Stock position parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <WarehouseSelect
              id="stock-position-warehouse"
              label="WAREHOUSE"
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <ProductSelect
              id="stock-position-product"
              label="PRODUCT"
              value={productInput}
              onChange={setProductInput}
            />
            <ToggleField
              id="stock-position-below-rop"
              label="BELOW ROP ONLY"
              checked={belowRopInput}
              onChange={setBelowRopInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="stock-position-title">
        <PanelHead
          title="STOCK POSITION"
          id="stock-position-title"
          meta={data ? `${data.pagination.total} ROWS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING PRODUCT-WAREHOUSE POSITIONS." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE STOCK POSITION COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.link_id}
              caption="Stock position by product and warehouse with sellable on hand, allocated, available, backordered, committed, on order, inventory position, projected, effective reorder point and flags."
              emptyTitle="NO STOCK POSITIONS"
              emptyMessage="NO PRODUCT-WAREHOUSE POSITIONS FOR THE CURRENT FILTERS."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="ROWS"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
