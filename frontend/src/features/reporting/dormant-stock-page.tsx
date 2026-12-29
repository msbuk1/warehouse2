import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import type { DormantStockRowOut } from "./api";
import { WarehouseSelect } from "./filter-selects";
import { cleanExportParams } from "./format";
import { TotalsStrip } from "./gl-tree-table";
import {
  NumberField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { dormantStockQueryOptions } from "./queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface DormantStockSearch {
  /** "" means the server default window. */
  days: string;
  warehouseId: string;
  page: number;
}

const PAGE_SIZE = 20;

export function DormantStockPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<DormantStockSearch>) {
  const [daysInput, setDaysInput] = useState(search.days);
  const [warehouseInput, setWarehouseInput] = useState(search.warehouseId);
  const daysValue = search.days.trim() === "" ? undefined : Number(search.days);

  const query = useQuery(
    dormantStockQueryOptions({
      days:
        daysValue !== undefined && Number.isFinite(daysValue) && daysValue >= 1
          ? daysValue
          : undefined,
      warehouseId: search.warehouseId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({ days: daysInput, warehouseId: warehouseInput, page: 1 });
  const reset = () => {
    setDaysInput("");
    setWarehouseInput("");
    onSearchChange({ days: "", warehouseId: "", page: 1 });
  };

  const columns: DataTableColumn<DormantStockRowOut>[] = [
    {
      key: "product",
      header: t("common.product", "Product"),
      render: (row) => (
        <>
          <span className="sku">{row.product_code}</span> {row.product_name}
        </>
      ),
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
      key: "last",
      header: t("reporting.last-movement", "Last movement"),
      render: (row) => formatTimestamp(row.last_movement_at),
    },
  ];

  return (
    <ReportShell
      title={t("reporting.dormant-stock", "Dormant stock")}
      subtitle={
        data
          ? t(
            "reporting.no-movement-for-days-days-since-cutoff",
            "No movement for {days} days · Since {cutoff}",
            { days: data.meta.days, cutoff: formatDate(data.meta.cutoff) },
          )
          : t("reporting.read-only-never-deactivates-anything", "Read-only · Never deactivates anything")
      }
      printSummary={
        data
          ? t(
            "reporting.days-days-cutoff-cutoff-total-rows",
            "{days} days · Cutoff {cutoff} · {total} rows",
            { days: data.meta.days, cutoff: formatDate(data.meta.cutoff), total: data.pagination.total },
          )
          : t("common.loading", "Loading")
      }
      exportRequest={
        canExport
          ? {
              reportKey: "dormant_stock",
              params: cleanExportParams({
                days: daysValue,
                warehouse_id: search.warehouseId,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label={t("reporting.dormant-stock-parameters", "Dormant stock parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.dormant-stock-parameters", "Dormant stock parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <NumberField
              id="dormant-days"
              label={t("reporting.days-without-movement", "Days without movement")}
              value={daysInput}
              min={1}
              placeholder={t("reporting.server-default", "Server default")}
              onChange={setDaysInput}
            />
            <WarehouseSelect
              id="dormant-warehouse"
              label={t("common.warehouse", "Warehouse")}
              value={warehouseInput}
              onChange={setWarehouseInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="dormant-title">
        <PanelHead
          title={t("reporting.dormant-stock", "Dormant stock")}
          id="dormant-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-stock-with-no-recent-movement", "Reading stock with no recent movement.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-dormant-stock-report-could-not-be",
              "The dormant stock report could not be loaded.",
            )}
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: t("reporting.days-without-movement", "Days without movement"),
                    value: String(data.meta.days),
                    testId: "dormant-days-meta",
                  },
                  {
                    label: t("reporting.cutoff-date", "Cutoff date"),
                    value: formatDate(data.meta.cutoff),
                    testId: "dormant-cutoff",
                  },
                  {
                    label: t("reporting.as-of", "As of"),
                    value: formatDate(data.meta.as_of),
                  },
                  {
                    label: t("common.rows-2", "Rows"),
                    value: String(data.pagination.total),
                  },
                ]}
              />
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                `${row.product_id}:${row.warehouse_id}:${row.location_id}`
              }
              caption={t(
                "reporting.stock-with-no-movement-inside-the-window",
                "Stock with no movement inside the window, with quantity, WAC, value and last movement.",
              )}
              emptyTitle={t("reporting.no-dormant-stock", "No dormant stock")}
              emptyMessage={t(
                "reporting.every-stock-row-moved-inside-the-window",
                "Every stock row moved inside the window.",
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
