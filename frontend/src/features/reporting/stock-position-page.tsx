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
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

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
      header: t("common.product", "Product"),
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
      header: t("common.warehouse", "Warehouse"),
      render: (row) => `${row.warehouse_code} · ${row.warehouse_name}`,
    },
    { key: "sellable", header: t("reporting.sellable-on-hand", "Sellable on hand"), numeric: true, render: qty("sellable_on_hand") },
    { key: "allocated", header: t("common.allocated", "Allocated"), numeric: true, render: qty("allocated") },
    { key: "available", header: t("reporting.available", "Available"), numeric: true, render: qty("available") },
    { key: "backordered", header: t("reporting.backordered", "Backordered"), numeric: true, render: qty("backordered") },
    { key: "committed", header: t("reporting.committed", "Committed"), numeric: true, render: qty("committed") },
    { key: "on_order", header: t("reporting.on-order", "On order"), numeric: true, render: qty("on_order") },
    { key: "position", header: t("reporting.inventory-position", "Inventory position"), numeric: true, render: qty("inventory_position") },
    { key: "projected", header: t("reporting.projected", "Projected"), numeric: true, render: qty("projected") },
    {
      key: "rop",
      header: t("reporting.effective-rop", "Effective ROP"),
      numeric: true,
      render: (row) =>
        row.effective_reorder_point === null
          ? "—"
          : formatQuantity(row.effective_reorder_point),
    },
    {
      key: "flags",
      header: t("reporting.rop-flags", "ROP flags"),
      render: (row) =>
        row.rop_flags.length > 0 ? (
          <span className="row-flags">
            {row.rop_flags.map((flag) => (
              <StatusPill key={flag} tone="muted">
                {sentenceCase(flag)}
              </StatusPill>
            ))}
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "below",
      header: t("reporting.below-rop", "Below ROP"),
      render: (row) =>
        row.below_rop ? <StatusPill tone="warning">{t("reporting.below-rop", "Below ROP")}</StatusPill> : "—",
    },
  ];

  return (
    <ReportShell
      title={t("reporting.stock-position", "Stock position")}
      subtitle={t(
        "reporting.on-hand-allocated-available-on-order-projected",
        "On hand · Allocated · Available · On order · Projected",
      )}
      printSummary={
        data
          ? (search.belowRop ? t(
            "reporting.total-product-warehouse-rows-below-rop-only",
            "{total} product-warehouse rows · Below ROP only",
            { total: data.pagination.total },
          ) : t(
            "reporting.total-product-warehouse-rows",
            "{total} product-warehouse rows",
            { total: data.pagination.total },
          ))
          : t("common.loading", "Loading")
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
        <Panel aria-label={t("reporting.stock-position-parameters", "Stock position parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.stock-position-parameters", "Stock position parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <WarehouseSelect
              id="stock-position-warehouse"
              label={t("common.warehouse", "Warehouse")}
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <ProductSelect
              id="stock-position-product"
              label={t("common.product", "Product")}
              value={productInput}
              onChange={setProductInput}
            />
            <ToggleField
              id="stock-position-below-rop"
              label={t("reporting.below-rop-only", "Below ROP only")}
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
          title={t("reporting.stock-position", "Stock position")}
          id="stock-position-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-product-warehouse-positions", "Reading product-warehouse positions.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t("reporting.the-stock-position-could-not-be-loaded", "The stock position could not be loaded.")}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.link_id}
              caption={t(
                "reporting.stock-position-by-product-and-warehouse-with",
                "Stock position by product and warehouse with sellable on hand, allocated, available, backordered, committed, on order, inventory position, projected, effective reorder point and flags.",
              )}
              emptyTitle={t("reporting.no-stock-positions", "No stock positions")}
              emptyMessage={t(
                "reporting.no-product-warehouse-positions-for-the-current",
                "No product-warehouse positions for the current filters.",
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
                unit={t("common.rows", "rows")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
