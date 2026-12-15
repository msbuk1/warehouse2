import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatMoneyGBP } from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import type { SupplierPerformanceRowOut } from "./api";
import { cleanExportParams, formatRatePercent } from "./format";
import {
  DateField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { supplierPerformanceQueryOptions } from "./queries";

export interface SupplierPerformanceSearch {
  fromDate: string;
  toDate: string;
  page: number;
}

const PAGE_SIZE = 20;

export function SupplierPerformancePage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<SupplierPerformanceSearch>) {
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);

  const query = useQuery(
    supplierPerformanceQueryOptions({
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({ fromDate: fromInput, toDate: toInput, page: 1 });
  const reset = () => {
    setFromInput("");
    setToInput("");
    onSearchChange({ fromDate: "", toDate: "", page: 1 });
  };

  const columns: DataTableColumn<SupplierPerformanceRowOut>[] = [
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => (
        <>
          {row.supplier_code ? <span className="sku">{row.supplier_code}</span> : null}{" "}
          {row.supplier_name ?? "—"}
        </>
      ),
    },
    {
      key: "fill",
      header: "FILL RATE",
      numeric: true,
      render: (row) => formatRatePercent(row.fill_rate),
    },
    {
      key: "ordered",
      header: "ORDERED",
      numeric: true,
      render: (row) => formatQuantity(row.ordered_quantity),
    },
    {
      key: "received",
      header: "RECEIVED",
      numeric: true,
      render: (row) => formatQuantity(row.received_quantity),
    },
    {
      key: "on_time",
      header: "ON-TIME RATE",
      numeric: true,
      render: (row) => formatRatePercent(row.on_time_rate),
    },
    {
      key: "on_time_lines",
      header: "ON-TIME LINES",
      numeric: true,
      render: (row) =>
        `${row.on_time_receipt_lines} / ${row.receipt_lines_with_expected_date}`,
    },
    {
      key: "variance",
      header: "PRICE VARIANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_total),
    },
    {
      key: "variance_lines",
      header: "VARIANCE LINES",
      numeric: true,
      render: (row) => String(row.variance_line_count),
    },
    {
      key: "return_rate",
      header: "RETURN RATE",
      numeric: true,
      render: (row) => formatRatePercent(row.return_rate),
    },
    {
      key: "returned",
      header: "RETURNED",
      numeric: true,
      render: (row) => formatQuantity(row.returned_quantity),
    },
  ];

  return (
    <ReportShell
      title="SUPPLIER PERFORMANCE"
      subtitle={
        data?.meta.from_date && data?.meta.to_date
          ? `${data.meta.from_date} TO ${data.meta.to_date} · DERIVED READ-ONLY`
          : "DERIVED FROM POSTED RECEIPTS, INVOICES AND RETURNS"
      }
      printSummary={
        data
          ? `${data.meta.from_date ?? "ALL DATES"} TO ${data.meta.to_date ?? "ALL DATES"} · ${data.pagination.total} SUPPLIERS`
          : "LOADING"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "supplier_performance",
              params: cleanExportParams({
                from_date: search.fromDate,
                to_date: search.toDate,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Supplier performance parameters">
          <form
            className="filter-bar"
            aria-label="Supplier performance parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="supplier-perf-from"
              label="FROM"
              value={fromInput}
              onChange={setFromInput}
            />
            <DateField
              id="supplier-perf-to"
              label="TO"
              value={toInput}
              onChange={setToInput}
            />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="supplier-performance-title">
        <PanelHead
          title="SUPPLIER PERFORMANCE"
          id="supplier-performance-title"
          meta={data ? `${data.pagination.total} SUPPLIERS` : "LOADING"}
        />
        {query.isPending ? (
          <ReportLoading label="DERIVING SUPPLIER RATES FROM POSTED DOCUMENTS." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="THE SUPPLIER PERFORMANCE REPORT COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <p className="page-sub" data-testid="supplier-perf-semantics">
                {data.meta.semantics_note}
              </p>
              {data.meta.population_current_only ? (
                <p className="cell-sub" data-testid="supplier-perf-population">
                  CURRENT MASTER POPULATION ONLY
                </p>
              ) : null}
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.supplier_id}
              caption="Supplier performance with fill rate, ordered and received quantities, on-time rate, price variance and return rate."
              emptyTitle="NO SUPPLIER ACTIVITY"
              emptyMessage="NO POSTED RECEIPTS, INVOICES OR RETURNS IN THIS WINDOW."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="SUPPLIERS"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
