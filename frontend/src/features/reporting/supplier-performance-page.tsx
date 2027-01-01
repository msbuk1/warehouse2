import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatMoneyGBP } from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import { t } from "@/lib/labels";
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
const DATE_RANGE_ERROR = t("reporting.from-date-must-be-on-or-before", "From date must be on or before to date.");

export function SupplierPerformancePage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<SupplierPerformanceSearch>) {
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const [dateError, setDateError] = useState<string | null>(null);

  const query = useQuery(
    supplierPerformanceQueryOptions({
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () => {
    if (fromInput && toInput && fromInput > toInput) {
      setDateError(DATE_RANGE_ERROR);
      return;
    }
    setDateError(null);
    onSearchChange({ fromDate: fromInput, toDate: toInput, page: 1 });
  };
  const reset = () => {
    setDateError(null);
    setFromInput("");
    setToInput("");
    onSearchChange({ fromDate: "", toDate: "", page: 1 });
  };

  const columns: DataTableColumn<SupplierPerformanceRowOut>[] = [
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => (
        <>
          {row.supplier_code ? <span className="sku">{row.supplier_code}</span> : null}{" "}
          {row.supplier_name ?? "—"}
        </>
      ),
    },
    {
      key: "fill",
      header: t("reporting.fill-rate", "Fill rate"),
      numeric: true,
      render: (row) => formatRatePercent(row.fill_rate),
    },
    {
      key: "ordered",
      header: t("common.ordered", "Ordered"),
      numeric: true,
      render: (row) => formatQuantity(row.ordered_quantity),
    },
    {
      key: "received",
      header: t("common.received", "Received"),
      numeric: true,
      render: (row) => formatQuantity(row.received_quantity),
    },
    {
      key: "on_time",
      header: t("reporting.on-time-rate", "On-time rate"),
      numeric: true,
      render: (row) => formatRatePercent(row.on_time_rate),
    },
    {
      key: "on_time_lines",
      header: t("reporting.on-time-lines", "On-time lines"),
      numeric: true,
      render: (row) =>
        `${row.on_time_receipt_lines} / ${row.receipt_lines_with_expected_date}`,
    },
    {
      key: "variance",
      header: t("reporting.price-variance", "Price variance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_total),
    },
    {
      key: "variance_lines",
      header: t("reporting.variance-lines", "Variance lines"),
      numeric: true,
      render: (row) => String(row.variance_line_count),
    },
    {
      key: "return_rate",
      header: t("reporting.return-rate", "Return rate"),
      numeric: true,
      render: (row) => formatRatePercent(row.return_rate),
    },
    {
      key: "returned",
      header: t("reporting.returned", "Returned"),
      numeric: true,
      render: (row) => formatQuantity(row.returned_quantity),
    },
  ];

  return (
    <ReportShell
      title={t("reporting.supplier-performance", "Supplier performance")}
      subtitle={
        data?.meta.from_date && data?.meta.to_date
          ? t(
            "reporting.from-date-to-to-date-derived-read-only",
            "{fromDate} to {toDate} · Derived read-only",
            { fromDate: data.meta.from_date, toDate: data.meta.to_date },
          )
          : t(
            "reporting.derived-from-posted-receipts-invoices-and-returns",
            "Derived from posted receipts, invoices and returns",
          )
      }
      printSummary={
        data
          ? t(
            "reporting.from-date-to-to-date-total-suppliers",
            "{fromDate} to {toDate} · {total} suppliers",
            { fromDate: data.meta.from_date ?? t("reporting.all-dates-2", "All dates"), toDate: data.meta.to_date ?? t("reporting.all-dates", "all dates"), total: data.pagination.total },
          )
          : t("common.loading", "Loading")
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
        <Panel aria-label={t("reporting.supplier-performance-parameters", "Supplier performance parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.supplier-performance-parameters", "Supplier performance parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="supplier-perf-from"
              label={t("common.from", "From")}
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "supplier-perf-date-error" : undefined}
            />
            <DateField
              id="supplier-perf-to"
              label={t("common.to", "To")}
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "supplier-perf-date-error" : undefined}
            />
            <ParamActions onReset={reset} />
          </form>
          {dateError ? (
            <PanelBody>
              <div
                className="error-state"
                id="supplier-perf-date-error"
                role="alert"
                data-testid="supplier-perf-date-error"
              >
                {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="supplier-performance-title">
        <PanelHead
          title={t("reporting.supplier-performance", "Supplier performance")}
          id="supplier-performance-title"
          meta={data ? t("reporting.total-suppliers", "{total} suppliers", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t(
            "reporting.deriving-supplier-rates-from-posted-documents",
            "Deriving supplier rates from posted documents.",
          )} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-supplier-performance-report-could-not-be",
              "The supplier performance report could not be loaded.",
            )}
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
                  {t("reporting.current-master-population-only", "Current master population only")}
                </p>
              ) : null}
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) => row.supplier_id}
              caption={t(
                "reporting.supplier-performance-with-fill-rate-ordered-and",
                "Supplier performance with fill rate, ordered and received quantities, on-time rate, price variance and return rate.",
              )}
              emptyTitle={t("reporting.no-supplier-activity", "No supplier activity")}
              emptyMessage={t(
                "reporting.no-posted-receipts-invoices-or-returns-in",
                "No posted receipts, invoices or returns in this window.",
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
                unit={t("reporting.suppliers", "suppliers")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
