import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { customersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import type { SalesInvoiceListOut } from "./api";
import {
  INVOICE_PAGE_SIZE,
  INVOICE_STATUS_FILTER_OPTIONS,
  INVOICE_TYPE_FILTER_OPTIONS,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { salesInvoicesQueryOptions } from "./queries";

export interface InvoiceListPageProps {
  /** Fixed CREDIT_NOTE for the Credit Notes screen; omit for invoices. */
  fixedInvoiceType?: "CREDIT_NOTE";
  /** Fixed INVOICE for the Sales Invoices screen. */
  defaultInvoiceType?: "INVOICE";
}

interface AppliedFilters {
  search: string;
  customerId: string;
  status: string;
  invoiceType: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  customerId: "",
  status: "",
  invoiceType: "",
  dateFrom: "",
  dateTo: "",
};

/**
 * Sales-invoice / credit-note worklist (feature 17): server-derived
 * open balances are displayed as returned, never recomputed here.
 */
export function InvoiceListPage({ fixedInvoiceType, defaultInvoiceType }: InvoiceListPageProps) {
  const isCreditNotes = fixedInvoiceType === "CREDIT_NOTE";
  const [searchInput, setSearchInput] = useState("");
  const [customerInput, setCustomerInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [typeInput, setTypeInput] = useState(defaultInvoiceType ?? "");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>({
    ...EMPTY_FILTERS,
    invoiceType: fixedInvoiceType ?? defaultInvoiceType ?? "",
  });
  const [page, setPage] = useState(1);

  const query = useQuery(
    salesInvoicesQueryOptions({
      page,
      pageSize: INVOICE_PAGE_SIZE,
      customerId: applied.customerId || undefined,
      status: applied.status || undefined,
      invoiceType: applied.invoiceType || undefined,
      search: applied.search || undefined,
      dateFrom: applied.dateFrom || undefined,
      dateTo: applied.dateTo || undefined,
    }),
  );
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerById = useMemo(
    () => new Map((customersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [customersQuery.data?.data],
  );

  const columns: DataTableColumn<SalesInvoiceListOut>[] = [
    {
      key: "documentNumber",
      header: isCreditNotes ? t("sales-invoicing.credit-note", "Credit note #") : t("common.invoice", "Invoice #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => {
        if (row.customer_code || row.customer_name) {
          return [row.customer_code, row.customer_name].filter(Boolean).join(" · ");
        }
        const customer = customerById.get(row.customer_id);
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={invoiceStatusTone(row.status)}>
          {invoiceStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    { key: "documentDate", header: t("common.document-date", "Document date"), render: (row) => row.document_date },
    { key: "dueDate", header: t("common.due-date", "Due date"), render: (row) => row.due_date },
    {
      key: "grandTotal",
      header: t("sales-invoicing.gross-total", "Gross total"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "openBalance",
      header: t("common.open-balance", "Open balance"),
      numeric: true,
      render: (row) =>
        row.invoice_type === "CREDIT_NOTE" ? "—" : formatMoneyGBP(row.open_balance),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/sales-invoices/$salesInvoiceId"
          params={{ salesInvoiceId: row.id }}
          aria-label={t(
            "common.open-document-number",
            "Open {documentNumber}",
            { documentNumber: row.document_number },
          )}
        >
          {t("common.open", "Open")}
        </Link>
      ),
    },
  ];

  const filterActive = Object.entries(applied).some(
    ([key, value]) =>
      value !== "" &&
      !(key === "invoiceType" && value === (fixedInvoiceType ?? defaultInvoiceType ?? "")),
  );
  const title = isCreditNotes ? t("sales-invoicing.sales-credit-notes", "Sales credit notes") : t("sales-invoicing.sales-invoices", "Sales invoices");
  const subtitle = isCreditNotes
    ? t(
      "sales-invoicing.order-to-cash-credits-against-issued-sales",
      "Order to cash · Credits against issued sales invoices",
    )
    : t(
      "sales-invoicing.order-to-cash-issued-from-dispatched-shipments",
      "Order to cash · Issued from dispatched shipments",
    );

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: isCreditNotes ? t("sales-invoicing.credit-notes", "Credit notes") : t("sales-invoicing.sales-invoices", "Sales invoices") },
        ]}
        actions={
          isCreditNotes ? (
            <Link className="btn btn-primary" to="/sales/credit-notes/new" search={{ originalInvoiceId: undefined }}>
              {t("sales-invoicing.new-credit-note", "New credit note")}
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="sales-invoice-list-title">
        <PanelHead
          title={isCreditNotes ? t("sales-invoicing.credit-note-worklist", "Credit note worklist") : t("sales-invoicing.sales-invoice-worklist", "Sales invoice worklist")}
          id="sales-invoice-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("sales-invoicing.sales-invoice-filters", "Sales invoice filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              customerId: customerInput,
              status: statusInput,
              invoiceType: fixedInvoiceType ?? typeInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="invoice-list-search">
              {t("sales-invoicing.search-sales-invoices", "Search sales invoices")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="invoice-list-search"
                type="search"
                placeholder={t("sales-invoicing.search-invoice-number", "Search invoice number")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-customer">{t("common.customer", "Customer")}</label>
            <Select
              id="invoice-list-customer"
              aria-label={t("common.customer", "Customer")}
              value={customerInput}
              onChange={(event) => setCustomerInput(event.target.value)}
            >
              <option value="">{t("common.all-customers", "All customers")}</option>
              {(customersQuery.data?.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.code} · {customer.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-status">{t("common.status", "Status")}</label>
            <Select
              id="invoice-list-status"
              aria-label={t("sales-invoicing.invoice-status", "Invoice status")}
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {INVOICE_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          {!isCreditNotes ? (
            <div className="filter-field">
              <label htmlFor="invoice-list-type">{t("common.type", "Type")}</label>
              <Select
                id="invoice-list-type"
                aria-label={t("sales-invoicing.invoice-type", "Invoice type")}
                value={typeInput}
                onChange={(event) => setTypeInput(event.target.value)}
              >
                {INVOICE_TYPE_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div className="filter-field">
            <label htmlFor="invoice-list-date-from">{t("common.from", "From")}</label>
            <Input
              id="invoice-list-date-from"
              aria-label={t("sales-invoicing.document-date-from", "Document date from")}
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-date-to">{t("common.to", "To")}</label>
            <Input
              id="invoice-list-date-to"
              aria-label={t("sales-invoicing.document-date-to", "Document date to")}
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setCustomerInput("");
                setStatusInput("");
                setTypeInput(defaultInvoiceType ?? "");
                setDateFromInput("");
                setDateToInput("");
                setApplied({
                  ...EMPTY_FILTERS,
                  invoiceType: fixedInvoiceType ?? defaultInvoiceType ?? "",
                });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{isCreditNotes ? t("sales-invoicing.loading-credit-notes", "Loading credit notes") : t("sales-invoicing.loading-sales-invoices", "Loading sales invoices")}</strong>
            {t("sales-invoicing.reading-the-worklist", "Reading the worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                (isCreditNotes ? t(
                  "sales-invoicing.the-credit-note-list-could-not-be",
                  "The credit note list could not be loaded.",
                ) : t(
                  "sales-invoicing.the-sales-invoice-list-could-not-be",
                  "The sales invoice list could not be loaded.",
                )),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "sales-invoicing.sales-invoices-and-credit-notes-with-customer",
              "Sales invoices and credit notes with customer, status, document and due dates, gross totals and open balances.",
            )}
            emptyTitle={filterActive ? t("sales-invoicing.no-matching-records", "No matching records") : isCreditNotes ? t("sales-invoicing.no-credit-notes", "No credit notes") : t("sales-invoicing.no-sales-invoices", "No sales invoices")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("sales-invoicing.issued-documents-appear-here", "Issued documents appear here.")
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={isCreditNotes ? t("sales-invoicing.credit-notes", "Credit notes") : t("sales-invoicing.sales-invoices", "Sales invoices")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
