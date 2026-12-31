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
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface InventoryValuationSearch {
  warehouseId: string;
  categoryCode: string;
  page: number;
}

const PAGE_SIZE = 20;

export function InventoryValuationPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<InventoryValuationSearch>) {
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);
  const [categoryInput, setCategoryInput] = useState(search.categoryCode);

  const query = useQuery(
    inventoryValuationQueryOptions({
      warehouseId: search.warehouseId || undefined,
      categoryCode: search.categoryCode || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;
  const hasNegative = data ? !isZeroDecimal(data.totals.negative_value_total) : false;

  const apply = () =>
    onSearchChange({
      warehouseId: warehouseInput,
      categoryCode: categoryInput,
      page: 1,
    });
  const reset = () => {
    setWarehouseInput("");
    setCategoryInput("");
    onSearchChange({ warehouseId: "", categoryCode: "", page: 1 });
  };

  const columns: DataTableColumn<InventoryValuationRowOut>[] = [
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
      header: t("common.category", "Category"),
      render: (row) => row.category_name ?? "—",
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code,
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      render: (row) => (
        <>
          {row.location_code}{" "}
          <span className="cell-sub">{sentenceCase(row.location_type)}</span>
        </>
      ),
    },
    {
      key: "qty",
      header: t("reporting.qty-on-hand", "Qty on hand"),
      numeric: true,
      render: (row) => formatQuantity(row.qty_on_hand),
    },
    {
      key: "wac",
      header: t("reporting.wac", "WAC"),
      numeric: true,
      render: (row) => formatQuantity(row.wac),
    },
    {
      key: "value",
      header: t("common.value", "Value"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.value),
    },
    {
      key: "flag",
      header: t("reporting.flag", "Flag"),
      render: (row) =>
        row.is_negative ? <StatusPill tone="danger">{t("reporting.negative", "Negative")}</StatusPill> : "—",
    },
  ];

  return (
    <ReportShell
      title={t("reporting.inventory-valuation", "Inventory valuation")}
      subtitle={
        data
          ? t(
            "reporting.as-of-as-of-on-hand-wac",
            "As of {asOf} · On hand × WAC",
            { asOf: formatDate(data.meta.as_of) },
          )
          : t("reporting.on-hand-product-wac", "On hand × product WAC")
      }
      printSummary={
        data
          ? t(
            "reporting.as-of-as-of-total-total-value",
            "As of {asOf} · Total {totalValue}",
            { asOf: formatDate(data.meta.as_of), totalValue: formatMoneyGBP(data.totals.total_value) },
          )
          : t("common.loading", "Loading")
      }
      exportRequest={
        canExport
          ? {
              reportKey: "inventory_valuation",
              params: cleanExportParams({
                warehouse_id: search.warehouseId,
                category_code: search.categoryCode,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label={t("reporting.inventory-valuation-parameters", "Inventory valuation parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.inventory-valuation-parameters", "Inventory valuation parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <WarehouseSelect
              id="valuation-warehouse"
              label={t("common.warehouse", "Warehouse")}
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <CategorySelect
              id="valuation-category"
              label={t("common.category", "Category")}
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
          title={t("reporting.inventory-valuation", "Inventory valuation")}
          id="inventory-valuation-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-stock-balances-at-wac", "Reading stock balances at WAC.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-inventory-valuation-could-not-be-loaded",
              "The inventory valuation could not be loaded.",
            )}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: t("reporting.total-value", "Total value"),
                    value: formatMoneyGBP(data.totals.total_value),
                    testId: "valuation-total",
                  },
                  {
                    label: t("reporting.positive-value", "Positive value"),
                    value: formatMoneyGBP(data.totals.positive_value_total),
                    testId: "valuation-positive",
                  },
                  {
                    label: t("reporting.negative-value", "Negative value"),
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
                  {t(
                    "reporting.negative-stock-value-negative-value-total-is-included-in",
                    "Negative stock value {negativeValueTotal} is included in the total value.",
                    { negativeValueTotal: formatMoneyGBP(data.totals.negative_value_total) },
                  )}
                </div>
              </div>
            ) : null}
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                `${row.product_id}:${row.warehouse_id}:${row.location_id}`
              }
              caption={t(
                "reporting.inventory-valuation-by-product-and-location-with",
                "Inventory valuation by product and location with quantity on hand, weighted average cost and value.",
              )}
              emptyTitle={t("reporting.no-stock", "No stock")}
              emptyMessage={t(
                "reporting.no-valued-stock-for-the-current-filters",
                "No valued stock for the current filters.",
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
