import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatMoneyGBP } from "@/features/ledger/format";
import type {
  PurchaseGroupBy,
  SalesGroupBy,
} from "./api";
import { cleanExportParams } from "./format";
import {
  DateField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import {
  purchaseAnalysisQueryOptions,
  salesAnalysisQueryOptions,
} from "./queries";

export interface AnalysisSearch {
  groupBy: string;
  fromDate: string;
  toDate: string;
  page: number;
}

const PAGE_SIZE = 20;

interface AnalysisRowShape {
  party_code: string | null;
  party_name: string | null;
  product_code: string | null;
  product_name: string | null;
  category_name: string | null;
  vat_amount: string;
  document_count: number;
}

function GroupByToggle({
  idPrefix,
  options,
  value,
  onChange,
}: {
  idPrefix: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="filter-field">
      <span className="mini-label" id={`${idPrefix}-groupby-label`}>
        Group by
      </span>
      <div
        className="segmented"
        role="group"
        aria-labelledby={`${idPrefix}-groupby-label`}
      >
        {options.map((option) => (
          <Button
            key={option.value}
            size="sm"
            variant={value === option.value ? "primary" : "default"}
            aria-pressed={value === option.value}
            data-testid={`${idPrefix}-groupby-${option.value}`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export type SalesAnalysisPageProps = ReportSearchProps<AnalysisSearch>;

export function SalesAnalysisPage(props: SalesAnalysisPageProps) {
  const { search, onSearchChange, canExport } = props;
  const [groupByInput, setGroupByInput] = useState(
    search.groupBy || "customer",
  );
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const groupBy = (search.groupBy || "customer") as SalesGroupBy;

  const query = useQuery(
    salesAnalysisQueryOptions({
      groupBy,
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({
      groupBy: groupByInput,
      fromDate: fromInput,
      toDate: toInput,
      page: 1,
    });
  const reset = () => {
    setGroupByInput("customer");
    setFromInput("");
    setToInput("");
    onSearchChange({ groupBy: "customer", fromDate: "", toDate: "", page: 1 });
  };

  const columns: DataTableColumn<AnalysisRowShape & { net_revenue: string }>[] =
    groupBy === "product"
      ? [
          {
            key: "product",
            header: "Product",
            render: (row) => (
              <>
                {row.product_code ? <span className="sku">{row.product_code}</span> : null}{" "}
                {row.product_name ?? "—"}
              </>
            ),
          },
          {
            key: "category",
            header: "Category",
            render: (row) => row.category_name ?? "—",
          },
        ]
      : [
          {
            key: "party",
            header: "Customer",
            render: (row) => (
              <>
                {row.party_code ? <span className="sku">{row.party_code}</span> : null}{" "}
                {row.party_name ?? "—"}
              </>
            ),
          },
        ];
  columns.push(
    {
      key: "net",
      header: "Net revenue",
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_revenue),
    },
    {
      key: "vat",
      header: "VAT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "docs",
      header: "Documents",
      numeric: true,
      render: (row) => String(row.document_count),
    },
  );

  return (
    <ReportShell
      title="Sales analysis"
      subtitle={data ? data.meta.semantics_note : "Posted sales invoices and credit notes"}
      printSummary={
        data
          ? `Group by ${data.meta.group_by} · ${data.meta.from_date ?? "all dates"} to ${data.meta.to_date ?? "all dates"}`
          : "Loading"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "sales_analysis",
              params: cleanExportParams({
                group_by: groupBy,
                from_date: search.fromDate,
                to_date: search.toDate,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Sales analysis parameters">
          <form
            className="filter-bar"
            aria-label="Sales analysis parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <GroupByToggle
              idPrefix="sales-analysis"
              options={[
                { value: "customer", label: "Customer" },
                { value: "product", label: "Product" },
              ]}
              value={groupByInput}
              onChange={setGroupByInput}
            />
            <DateField id="sales-analysis-from" label="From" value={fromInput} onChange={setFromInput} />
            <DateField id="sales-analysis-to" label="To" value={toInput} onChange={setToInput} />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="sales-analysis-title">
        <PanelHead
          title="Sales analysis"
          id="sales-analysis-title"
          meta={data ? `${data.pagination.total} rows` : "Loading"}
        />
        {query.isPending ? (
          <ReportLoading label="Reading posted sales documents." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="The sales analysis could not be loaded."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <p className="page-sub" data-testid="sales-analysis-semantics">
                {data.meta.semantics_note}
              </p>
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                row.party_id ??
                row.product_id ??
                row.party_code ??
                row.product_code ??
                "unassigned"
              }
              caption={`Sales analysis grouped by ${groupBy} with net revenue, VAT and document count.`}
              emptyTitle="No sales"
              emptyMessage="No posted sales documents in this window."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="rows"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}

export type PurchaseAnalysisPageProps = ReportSearchProps<AnalysisSearch>;

export function PurchaseAnalysisPage(props: PurchaseAnalysisPageProps) {
  const { search, onSearchChange, canExport } = props;
  const [groupByInput, setGroupByInput] = useState(
    search.groupBy || "supplier",
  );
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const groupBy = (search.groupBy || "supplier") as PurchaseGroupBy;

  const query = useQuery(
    purchaseAnalysisQueryOptions({
      groupBy,
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({
      groupBy: groupByInput,
      fromDate: fromInput,
      toDate: toInput,
      page: 1,
    });
  const reset = () => {
    setGroupByInput("supplier");
    setFromInput("");
    setToInput("");
    onSearchChange({ groupBy: "supplier", fromDate: "", toDate: "", page: 1 });
  };

  const columns: DataTableColumn<AnalysisRowShape & { net_amount: string }>[] =
    groupBy === "product"
      ? [
          {
            key: "product",
            header: "Product",
            render: (row) => (
              <>
                {row.product_code ? <span className="sku">{row.product_code}</span> : null}{" "}
                {row.product_name ?? "—"}
              </>
            ),
          },
          {
            key: "category",
            header: "Category",
            render: (row) => row.category_name ?? "—",
          },
        ]
      : [
          {
            key: "party",
            header: "Supplier",
            render: (row) => (
              <>
                {row.party_code ? <span className="sku">{row.party_code}</span> : null}{" "}
                {row.party_name ?? "—"}
              </>
            ),
          },
        ];
  columns.push(
    {
      key: "net",
      header: "Net amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_amount),
    },
    {
      key: "vat",
      header: "VAT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "docs",
      header: "Documents",
      numeric: true,
      render: (row) => String(row.document_count),
    },
  );

  return (
    <ReportShell
      title="Purchase analysis"
      subtitle={data ? data.meta.semantics_note : "Posted purchase invoices and supplier credits"}
      printSummary={
        data
          ? `Group by ${data.meta.group_by} · ${data.meta.from_date ?? "all dates"} to ${data.meta.to_date ?? "all dates"}`
          : "Loading"
      }
      exportRequest={
        canExport
          ? {
              reportKey: "purchase_analysis",
              params: cleanExportParams({
                group_by: groupBy,
                from_date: search.fromDate,
                to_date: search.toDate,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label="Purchase analysis parameters">
          <form
            className="filter-bar"
            aria-label="Purchase analysis parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <GroupByToggle
              idPrefix="purchase-analysis"
              options={[
                { value: "supplier", label: "Supplier" },
                { value: "product", label: "Product" },
              ]}
              value={groupByInput}
              onChange={setGroupByInput}
            />
            <DateField id="purchase-analysis-from" label="From" value={fromInput} onChange={setFromInput} />
            <DateField id="purchase-analysis-to" label="To" value={toInput} onChange={setToInput} />
            <ParamActions onReset={reset} />
          </form>
        </Panel>
      }
    >
      <Panel aria-labelledby="purchase-analysis-title">
        <PanelHead
          title="Purchase analysis"
          id="purchase-analysis-title"
          meta={data ? `${data.pagination.total} rows` : "Loading"}
        />
        {query.isPending ? (
          <ReportLoading label="Reading posted purchase documents." />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback="The purchase analysis could not be loaded."
            onRetry={() => void query.refetch()}
          />
        ) : data ? (
          <>
            <PanelBody>
              <p className="page-sub" data-testid="purchase-analysis-semantics">
                {data.meta.semantics_note}
              </p>
            </PanelBody>
            <DataTable
              columns={columns}
              rows={data.data}
              getRowKey={(row) =>
                row.party_id ??
                row.product_id ??
                row.party_code ??
                row.product_code ??
                "unassigned"
              }
              caption={`Purchase analysis grouped by ${groupBy} with net amount, VAT and document count.`}
              emptyTitle="No purchases"
              emptyMessage="No posted purchase documents in this window."
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) =>
                  onSearchChange({ ...search, page })
                }
                unit="rows"
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
