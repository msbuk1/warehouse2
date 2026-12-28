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
      header: isCreditNotes ? "Credit note #" : "Invoice #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: "Customer",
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
      header: "Status",
      render: (row) => (
        <StatusPill tone={invoiceStatusTone(row.status)}>
          {invoiceStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    { key: "documentDate", header: "Document date", render: (row) => row.document_date },
    { key: "dueDate", header: "Due date", render: (row) => row.due_date },
    {
      key: "grandTotal",
      header: "Gross total",
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "openBalance",
      header: "Open balance",
      numeric: true,
      render: (row) =>
        row.invoice_type === "CREDIT_NOTE" ? "—" : formatMoneyGBP(row.open_balance),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-link"
          to="/sales/sales-invoices/$salesInvoiceId"
          params={{ salesInvoiceId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  const filterActive = Object.entries(applied).some(
    ([key, value]) =>
      value !== "" &&
      !(key === "invoiceType" && value === (fixedInvoiceType ?? defaultInvoiceType ?? "")),
  );
  const title = isCreditNotes ? "Sales credit notes" : "Sales invoices";
  const subtitle = isCreditNotes
    ? "Order to cash · Credits against issued sales invoices"
    : "Order to cash · Issued from dispatched shipments";

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "Sales" },
          { label: isCreditNotes ? "Credit notes" : "Sales invoices" },
        ]}
        actions={
          isCreditNotes ? (
            <Link className="btn btn-primary" to="/sales/credit-notes/new" search={{ originalInvoiceId: undefined }}>
              New credit note
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="sales-invoice-list-title">
        <PanelHead
          title={isCreditNotes ? "Credit note worklist" : "Sales invoice worklist"}
          id="sales-invoice-list-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Sales invoice filters"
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
              Search sales invoices
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="invoice-list-search"
                type="search"
                placeholder="Search invoice number"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-customer">Customer</label>
            <Select
              id="invoice-list-customer"
              aria-label="Customer"
              value={customerInput}
              onChange={(event) => setCustomerInput(event.target.value)}
            >
              <option value="">All customers</option>
              {(customersQuery.data?.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.code} · {customer.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-status">Status</label>
            <Select
              id="invoice-list-status"
              aria-label="Invoice status"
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
              <label htmlFor="invoice-list-type">Type</label>
              <Select
                id="invoice-list-type"
                aria-label="Invoice type"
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
            <label htmlFor="invoice-list-date-from">From</label>
            <Input
              id="invoice-list-date-from"
              aria-label="Document date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="invoice-list-date-to">To</label>
            <Input
              id="invoice-list-date-to"
              aria-label="Document date to"
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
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
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading {isCreditNotes ? "credit notes" : "sales invoices"}</strong>
            Reading the worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                `The ${isCreditNotes ? "credit note" : "sales invoice"} list could not be loaded.`,
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Sales invoices and credit notes with customer, status, document and due dates, gross totals and open balances."
            emptyTitle={filterActive ? "No matching records" : isCreditNotes ? "No credit notes" : "No sales invoices"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "Issued documents appear here."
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
              unit={isCreditNotes ? "Credit notes" : "Sales invoices"}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
