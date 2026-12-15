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
      header: "PRODUCT",
      render: (row) => (
        <>
          <span className="sku">{row.product_code}</span> {row.product_name}
        </>
      ),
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
      key: "last",
      header: "LAST MOVEMENT",
      render: (row) => formatTimestamp(row.last_movement_at),
    },
  ];

  return (
    <ReportShell
      title="DORMANT STOCK"
      subtitle={
        data
          ? `NO MOVEMENT FOR ${data.meta.days} DAYS · SINCE ${formatDate(data.meta.cutoff)}`
          : "READ-ONLY · NEVER DEACTIVATES ANYTHING"
      }
      printSummary={
        data
          ? `${data.meta.days} DAYS · CUTOFF ${formatDate(data.meta.cutoff)} · ${data.pagination.total} ROWS`
          : "LOADING"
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
        <Panel aria-label="Dormant stock parameters">
          <form
            className="filter-bar"
            aria-label="Dormant stock parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <NumberField
              id="dormant-days"
              label="DAYS WITHOUT MOVEMENT"
              value={daysInput}
              min={1}
              placeholder="SERVER DEFAULT"
              onChange={setDaysInput}
            />
            <WarehouseSelect
              id="dormant-warehouse"
              label="WAREHOUSE"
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
          title="DORMANT STOCK"
          id="dormant-title"
          meta={data ? `${data.pagination.total} ROWS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="READING STOCK WITH NO RECENT MOVEMENT." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE DORMANT STOCK REPORT COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={[
                  {
                    label: "DAYS WITHOUT MOVEMENT",
                    value: String(data.meta.days),
                    testId: "dormant-days-meta",
                  },
                  {
                    label: "CUTOFF DATE",
                    value: formatDate(data.meta.cutoff),
                    testId: "dormant-cutoff",
                  },
                  {
                    label: "AS OF",
                    value: formatDate(data.meta.as_of),
                  },
                  {
                    label: "ROWS",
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
              caption="Stock with no movement inside the window, with quantity, WAC, value and last movement."
              emptyTitle="NO DORMANT STOCK"
              emptyMessage="EVERY STOCK ROW MOVED INSIDE THE WINDOW."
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
