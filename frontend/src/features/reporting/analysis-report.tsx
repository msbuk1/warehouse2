import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatMoneyGBP } from "@/features/ledger/format";
import { t } from "@/lib/labels";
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
const DATE_RANGE_ERROR = t("reporting.from-date-must-be-on-or-before", "From date must be on or before to date.");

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
        {t("reporting.group-by", "Group by")}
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
  const [dateError, setDateError] = useState<string | null>(null);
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

  const apply = () => {
    if (fromInput && toInput && fromInput > toInput) {
      setDateError(DATE_RANGE_ERROR);
      return;
    }
    setDateError(null);
    onSearchChange({
      groupBy: groupByInput,
      fromDate: fromInput,
      toDate: toInput,
      page: 1,
    });
  };
  const reset = () => {
    setDateError(null);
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
            header: t("common.product", "Product"),
            render: (row) => (
              <>
                {row.product_code ? <span className="sku">{row.product_code}</span> : null}{" "}
                {row.product_name ?? "—"}
              </>
            ),
          },
          {
            key: "category",
            header: t("common.category", "Category"),
            render: (row) => row.category_name ?? "—",
          },
        ]
      : [
          {
            key: "party",
            header: t("common.customer", "Customer"),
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
      header: t("reporting.net-revenue", "Net revenue"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_revenue),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "docs",
      header: t("reporting.documents", "Documents"),
      numeric: true,
      render: (row) => String(row.document_count),
    },
  );

  return (
    <ReportShell
      title={t("reporting.sales-analysis", "Sales analysis")}
      subtitle={data ? data.meta.semantics_note : t("reporting.posted-sales-invoices-and-credit-notes", "Posted sales invoices and credit notes")}
      printSummary={
        data
          ? t(
            "reporting.group-by-group-by-from-date-to-to-date",
            "Group by {groupBy} · {fromDate} to {toDate}",
            { groupBy: data.meta.group_by, fromDate: data.meta.from_date ?? t("reporting.all-dates", "all dates"), toDate: data.meta.to_date ?? t("reporting.all-dates", "all dates") },
          )
          : t("common.loading", "Loading")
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
        <Panel aria-label={t("reporting.sales-analysis-parameters", "Sales analysis parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.sales-analysis-parameters", "Sales analysis parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <GroupByToggle
              idPrefix="sales-analysis"
              options={[
                { value: "customer", label: t("common.customer", "Customer") },
                { value: "product", label: t("common.product", "Product") },
              ]}
              value={groupByInput}
              onChange={setGroupByInput}
            />
            <DateField
              id="sales-analysis-from"
              label={t("common.from", "From")}
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "sales-analysis-date-error" : undefined}
            />
            <DateField
              id="sales-analysis-to"
              label={t("common.to", "To")}
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "sales-analysis-date-error" : undefined}
            />
            <ParamActions onReset={reset} />
          </form>
          {dateError ? (
            <PanelBody>
              <div
                className="error-state"
                id="sales-analysis-date-error"
                role="alert"
                data-testid="sales-analysis-date-error"
              >
                {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="sales-analysis-title">
        <PanelHead
          title={t("reporting.sales-analysis", "Sales analysis")}
          id="sales-analysis-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-posted-sales-documents", "Reading posted sales documents.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t("reporting.the-sales-analysis-could-not-be-loaded", "The sales analysis could not be loaded.")}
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
              caption={t(
                "reporting.sales-analysis-grouped-by-group-by-with-net",
                "Sales analysis grouped by {groupBy} with net revenue, VAT and document count.",
                { groupBy },
              )}
              emptyTitle={t("reporting.no-sales", "No sales")}
              emptyMessage={t(
                "reporting.no-posted-sales-documents-in-this-window",
                "No posted sales documents in this window.",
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

export type PurchaseAnalysisPageProps = ReportSearchProps<AnalysisSearch>;

export function PurchaseAnalysisPage(props: PurchaseAnalysisPageProps) {
  const { search, onSearchChange, canExport } = props;
  const [groupByInput, setGroupByInput] = useState(
    search.groupBy || "supplier",
  );
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const [dateError, setDateError] = useState<string | null>(null);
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

  const apply = () => {
    if (fromInput && toInput && fromInput > toInput) {
      setDateError(DATE_RANGE_ERROR);
      return;
    }
    setDateError(null);
    onSearchChange({
      groupBy: groupByInput,
      fromDate: fromInput,
      toDate: toInput,
      page: 1,
    });
  };
  const reset = () => {
    setDateError(null);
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
            header: t("common.product", "Product"),
            render: (row) => (
              <>
                {row.product_code ? <span className="sku">{row.product_code}</span> : null}{" "}
                {row.product_name ?? "—"}
              </>
            ),
          },
          {
            key: "category",
            header: t("common.category", "Category"),
            render: (row) => row.category_name ?? "—",
          },
        ]
      : [
          {
            key: "party",
            header: t("common.supplier", "Supplier"),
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
      header: t("reporting.net-amount", "Net amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_amount),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "docs",
      header: t("reporting.documents", "Documents"),
      numeric: true,
      render: (row) => String(row.document_count),
    },
  );

  return (
    <ReportShell
      title={t("reporting.purchase-analysis", "Purchase analysis")}
      subtitle={data ? data.meta.semantics_note : t(
        "reporting.posted-purchase-invoices-and-supplier-credits",
        "Posted purchase invoices and supplier credits",
      )}
      printSummary={
        data
          ? t(
            "reporting.group-by-group-by-from-date-to-to-date",
            "Group by {groupBy} · {fromDate} to {toDate}",
            { groupBy: data.meta.group_by, fromDate: data.meta.from_date ?? t("reporting.all-dates", "all dates"), toDate: data.meta.to_date ?? t("reporting.all-dates", "all dates") },
          )
          : t("common.loading", "Loading")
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
        <Panel aria-label={t("reporting.purchase-analysis-parameters", "Purchase analysis parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.purchase-analysis-parameters", "Purchase analysis parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <GroupByToggle
              idPrefix="purchase-analysis"
              options={[
                { value: "supplier", label: t("common.supplier", "Supplier") },
                { value: "product", label: t("common.product", "Product") },
              ]}
              value={groupByInput}
              onChange={setGroupByInput}
            />
            <DateField
              id="purchase-analysis-from"
              label={t("common.from", "From")}
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "purchase-analysis-date-error" : undefined}
            />
            <DateField
              id="purchase-analysis-to"
              label={t("common.to", "To")}
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "purchase-analysis-date-error" : undefined}
            />
            <ParamActions onReset={reset} />
          </form>
          {dateError ? (
            <PanelBody>
              <div
                className="error-state"
                id="purchase-analysis-date-error"
                role="alert"
                data-testid="purchase-analysis-date-error"
              >
                {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="purchase-analysis-title">
        <PanelHead
          title={t("reporting.purchase-analysis", "Purchase analysis")}
          id="purchase-analysis-title"
          meta={data ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <ReportLoading label={t("reporting.reading-posted-purchase-documents", "Reading posted purchase documents.")} />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.the-purchase-analysis-could-not-be-loaded",
              "The purchase analysis could not be loaded.",
            )}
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
              caption={t(
                "reporting.purchase-analysis-grouped-by-group-by-with-net",
                "Purchase analysis grouped by {groupBy} with net amount, VAT and document count.",
                { groupBy },
              )}
              emptyTitle={t("reporting.no-purchases", "No purchases")}
              emptyMessage={t(
                "reporting.no-posted-purchase-documents-in-this-window",
                "No posted purchase documents in this window.",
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
