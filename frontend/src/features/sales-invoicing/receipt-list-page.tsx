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
import { customersQueryOptions, paymentMethodsQueryOptions } from "@/features/partners/queries";
import type { PaymentListOut } from "@/features/purchasing/payment-api";
import {
  PAYMENT_PAGE_SIZE,
  PAYMENT_STATUS_FILTER_OPTIONS,
  paymentStatusLabel,
  paymentStatusTone,
} from "@/features/purchasing/payment-constants";
import { paymentsQueryOptions } from "@/features/purchasing/payment-queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { RECEIPT_PAGE_SIZE } from "./constants";

export interface ReceiptListPageProps {
  canCreate: boolean;
}

/**
 * Customer receipts worklist (feature 17): the RECEIPT side of the
 * shared payments list. The supplier-payments screens keep their
 * exact PAYMENT behaviour; receipts live here under Sales.
 */
export function ReceiptListPage({ canCreate }: ReceiptListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [customerInput, setCustomerInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState({
    search: "",
    customerId: "",
    status: "",
    dateFrom: "",
    dateTo: "",
  });
  const [page, setPage] = useState(1);

  const query = useQuery(
    paymentsQueryOptions({
      page,
      pageSize: RECEIPT_PAGE_SIZE,
      customerId: applied.customerId || undefined,
      paymentType: "RECEIPT",
      status: applied.status || undefined,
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
  const methodsQuery = useQuery(paymentMethodsQueryOptions({ pageSize: 100 }));
  const methodById = useMemo(
    () => new Map((methodsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [methodsQuery.data?.data],
  );
  void PAYMENT_PAGE_SIZE;

  const columns: DataTableColumn<PaymentListOut>[] = [
    {
      key: "documentNumber",
      header: "Receipt #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: "Customer",
      render: (row) => {
        const customer = row.customer_id ? customerById.get(row.customer_id) : undefined;
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    {
      key: "method",
      header: "Method",
      render: (row) => {
        const method = methodById.get(row.payment_method_id);
        return method ? `${method.code} · ${method.name}` : "—";
      },
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={paymentStatusTone(row.status)}>
          {paymentStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    { key: "documentDate", header: "Bank date", render: (row) => row.document_date },
    {
      key: "accountingDate",
      header: "Accounting date",
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? <span className="cell-sub"> Late</span> : null}
        </>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "allocated",
      header: "Allocated",
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocated_amount),
    },
    {
      key: "unallocated",
      header: "To credit",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unallocated_amount),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/customer-receipts/$paymentId"
          params={{ paymentId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="Customer receipts"
        subtitle="Order to cash · Money in from customers with allocations"
        breadcrumbs={[{ label: "Banking" }, { label: "Customer receipts" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/customer-receipts/new">
              New receipt
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="receipt-list-title">
        <PanelHead
          title="Customer receipt worklist"
          id="receipt-list-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Customer receipt filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              customerId: customerInput,
              status: statusInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="receipt-list-search">
              Search customer receipts
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="receipt-list-search"
                type="search"
                placeholder="Search receipt number"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="receipt-list-customer">Customer</label>
            <Select
              id="receipt-list-customer"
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
            <label htmlFor="receipt-list-status">Status</label>
            <Select
              id="receipt-list-status"
              aria-label="Receipt status"
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {PAYMENT_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="receipt-list-date-from">From</label>
            <Input
              id="receipt-list-date-from"
              aria-label="Bank date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="receipt-list-date-to">To</label>
            <Input
              id="receipt-list-date-to"
              aria-label="Bank date to"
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
                setDateFromInput("");
                setDateToInput("");
                setApplied({ search: "", customerId: "", status: "", dateFrom: "", dateTo: "" });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading customer receipts</strong>
            Reading the receipt worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The customer receipt list could not be loaded.")}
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
            caption="Customer receipts with customer, payment method, status, bank and accounting dates and allocated and credit amounts."
            emptyTitle={filterActive ? "No matching receipts" : "No customer receipts"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No customer receipts have been posted yet."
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
              unit="customer receipts"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
