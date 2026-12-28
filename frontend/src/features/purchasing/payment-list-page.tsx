import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { paymentMethodsQueryOptions, suppliersQueryOptions } from "@/features/partners/queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import type { PaymentListOut } from "./payment-api";
import {
  PAYMENT_PAGE_SIZE,
  PAYMENT_STATUS_FILTER_OPTIONS,
  paymentStatusLabel,
  paymentStatusTone,
} from "./payment-constants";
import { paymentsQueryOptions } from "./payment-queries";

export interface PaymentListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  search: string;
  supplierId: string;
  status: string;
  isPrepayment: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  supplierId: "",
  status: "",
  isPrepayment: "",
  dateFrom: "",
  dateTo: "",
};

/**
 * Supplier-payment worklist (feature 12): posted payments with supplier
 * and method names, both dates (late flag prominent) and allocated vs
 * unallocated (credit) amounts. Codes/names/numbers, never GUIDs.
 */
export function PaymentListPage({ canCreate }: PaymentListPageProps) {
  const [searchInput, setSearchInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [prepaymentInput, setPrepaymentInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    paymentsQueryOptions({
      page,
      pageSize: PAYMENT_PAGE_SIZE,
      supplierId: applied.supplierId || undefined,
      status: applied.status || undefined,
      isPrepayment:
        applied.isPrepayment === "" ? undefined : applied.isPrepayment === "true",
      search: applied.search || undefined,
      dateFrom: applied.dateFrom || undefined,
      dateTo: applied.dateTo || undefined,
    }),
  );
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const methodsQuery = useQuery(paymentMethodsQueryOptions({ pageSize: 100 }));
  const methodById = useMemo(
    () => new Map((methodsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [methodsQuery.data?.data],
  );

  const columns: DataTableColumn<PaymentListOut>[] = [
    {
      key: "documentNumber",
      header: "Payment #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => {
        const supplier = row.supplier_id ? supplierById.get(row.supplier_id) : undefined;
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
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
    {
      key: "documentDate",
      header: "Bank date",
      render: (row) => row.document_date,
    },
    {
      key: "accountingDate",
      header: "Accounting date",
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? (
            <span className="cell-sub" data-testid={`payment-late-${row.id}`}>
              Late
            </span>
          ) : null}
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
          to="/purchasing/supplier-payments/$paymentId"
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
        title="Supplier payments"
        subtitle="Purchase to pay · Money out to suppliers with allocations"
        breadcrumbs={[{ label: "Banking" }, { label: "Supplier payments" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/purchasing/supplier-payments/new">
              New payment
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="payment-list-title">
        <PanelHead
          title="Supplier payment worklist"
          id="payment-list-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Supplier payment filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              supplierId: supplierInput,
              status: statusInput,
              isPrepayment: prepaymentInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="payment-list-search">
              Search supplier payments
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="payment-list-search"
                type="search"
                placeholder="Search payment number"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-supplier">Supplier</label>
            <Select
              id="payment-list-supplier"
              aria-label="Supplier"
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">All suppliers</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-status">Status</label>
            <Select
              id="payment-list-status"
              aria-label="Payment status"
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
            <label htmlFor="payment-list-prepayment">Prepayment</label>
            <Select
              id="payment-list-prepayment"
              aria-label="Prepayment flag"
              value={prepaymentInput}
              onChange={(event) => setPrepaymentInput(event.target.value)}
            >
              <option value="">All</option>
              <option value="false">Not prepayment</option>
              <option value="true">Prepayment</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-date-from">From</label>
            <Input
              id="payment-list-date-from"
              aria-label="Bank date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-date-to">To</label>
            <Input
              id="payment-list-date-to"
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
                setSupplierInput("");
                setStatusInput("");
                setPrepaymentInput("");
                setDateFromInput("");
                setDateToInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading supplier payments</strong>
            Reading the payment worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The supplier payment list could not be loaded.")}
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
            caption="Supplier payments with supplier, payment method, status, bank and accounting dates and allocated and credit amounts."
            emptyTitle={filterActive ? "No matching payments" : "No supplier payments"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No supplier payments have been posted yet."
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
              unit="Supplier payments"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
