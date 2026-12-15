import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import {
  formatDate,
  formatMoneyGBP,
  isZeroDecimal,
} from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import type { InventoryValuationRowOut } from "./api";
import { CategorySelect, WarehouseSelect } from "./filter-selects";
import { cleanExportParams } from "./format";
import { TotalsStrip } from "./gl-tree-table";
import {
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { inventoryValuationQueryOptions } from "./queries";

export interface InventoryValuationSearch {
  warehouseId: string;
  categoryId: string;
  page: number;
}

const PAGE_SIZE = 20;

export function InventoryValuationPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<InventoryValuationSearch>) {
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);
  const [categoryInput, setCategoryInput] = useState(search.categoryId);

  const query = useQuery(
    inventoryValuationQueryOptions({
      warehouseId: search.warehouseId || undefined,
      categoryId: search.categoryId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;
  const hasNegative = data ? !isZeroDecimal(data.totals.negative_value_total) : false;

  const apply = () =>
    onSearchChange({
      warehouseId: warehouseInput,
      categoryId: categoryInput,
      page: 1,
    });
  const reset = () => {
    setWarehouseInput("");
    setCategoryInput("");
    onSearchChange({ warehouseId: "", categoryId: "", page: 1 });
  };

  const columns: DataTableColumn<InventoryValuationRowOut>[] = [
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
              location_id: row.location_id,
            }}
          >
            {row.product_name}
          </Link>
        </>
      ),
    },
    {
      key: "category",
      header: "CATEGORY",
      render: (row) => row.category_name ?? "—",
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => row.warehouse_code,
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) => (
        <>
          {row.location_code}{" "}
          <span className="cell-sub">{row.location_type.replaceAll("_", " ")}</span>
        </>
      ),
    },
    {
      key: "qty",
      header: "QTY ON HAND",
      numeric: true,
      render: (row) => formatQuantity(row.qty_on_hand),
    },
    {
      key: "wac",
      header: "WAC",
      numeric: true,
      render: (row) => formatQuantity(row.wac),
    },
    {
      key: "value",
      header: "VALUE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.value),
    },
    {
      key: "flag",
      header: "FLAG",
      render: (row) =>
        row.is_negative ? <StatusPill tone="danger">NEGATIVE</StatusPill> : "—",
    },
  ];

  return (
    <ReportShell
      title="INVENTORY VALUATION"
      subtitle={
        data
          ? `AS OF ${formatDate(data.meta.as_of)} · ON HAND × WAC`
          : "ON HAND × PRODUCT WAC"
      }
      printSummary={
        data
          ? `AS OF ${formatDate(data.meta.as_of)} · TOTAL ${formatMoneyGBP(data.totals.total_value)}`
          : "LOADING"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "inventory_valuation",
              params: cleanExportParams({
                warehouse_id: search.warehouseId,
                category_id: search.categoryId,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Inventory valuation parameters">
          <form
            className="filter-bar"
            aria-label="Inventory valuation parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <WarehouseSelect
              id="valuation-warehouse"
              label="WAREHOUSE"
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <CategorySelect
              id="valuation-category"
              label="CATEGORY"
              value={categoryInput}
              onChange={setCategoryInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="inventory-valuation-title">
        <PanelHead
          title="INVENTORY VALUATION"
          id="inventory-valuation-title"
          meta={data ? `${data.pagination.total} ROWS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING STOCK BALANCES AT WAC." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE INVENTORY VALUATION COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: "TOTAL VALUE",
                    value: formatMoneyGBP(data.totals.total_value),
                    testId: "valuation-total",
                  },
                  {
                    label: "POSITIVE VALUE",
                    value: formatMoneyGBP(data.totals.positive_value_total),
                    testId: "valuation-positive",
                  },
                  {
                    label: "NEGATIVE VALUE",
                    value: formatMoneyGBP(data.totals.negative_value_total),
                    testId: "valuation-negative",
                  },
                ]}
              />
              <p className="page-sub" data-testid="valuation-semantics">
                {data.meta.semantics}
              </p>
            </PanelBody>
            {hasNegative ? (
              <div className="panel-body">
                <div
                  className="error-state"
                  role="alert"
                  data-testid="valuation-negative-callout"
                >
                  [!] NEGATIVE STOCK VALUE{" "}
                  {formatMoneyGBP(data.totals.negative_value_total)} IS
                  INCLUDED IN THE TOTAL VALUE.
                </div>
              </div>
            ) : null}
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                `${row.product_id}:${row.warehouse_id}:${row.location_id}`
              }
              caption="Inventory valuation by product and location with quantity on hand, weighted average cost and value."
              emptyTitle="NO STOCK"
              emptyMessage="NO VALUED STOCK FOR THE CURRENT FILTERS."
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
