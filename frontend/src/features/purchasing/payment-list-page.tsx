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
      header: "PAYMENT #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => {
        const supplier = row.supplier_id ? supplierById.get(row.supplier_id) : undefined;
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "method",
      header: "METHOD",
      render: (row) => {
        const method = methodById.get(row.payment_method_id);
        return method ? `${method.code} · ${method.name}` : "—";
      },
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={paymentStatusTone(row.status)}>
          {paymentStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "documentDate",
      header: "BANK DATE",
      render: (row) => row.document_date,
    },
    {
      key: "accountingDate",
      header: "ACCOUNTING DATE",
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? (
            <span className="cell-sub" data-testid={`payment-late-${row.id}`}>
              [!] LATE
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "allocated",
      header: "ALLOCATED",
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocated_amount),
    },
    {
      key: "unallocated",
      header: "TO CREDIT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unallocated_amount),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-action"
          to="/purchasing/supplier-payments/$paymentId"
          params={{ paymentId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          [ OPEN ]
        </Link>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="SUPPLIER PAYMENTS"
        subtitle="PURCHASE TO PAY · MONEY OUT TO SUPPLIERS WITH ALLOCATIONS"
        breadcrumbs={[{ label: "BANKING" }, { label: "SUPPLIER PAYMENTS" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/purchasing/supplier-payments/new">
              [ NEW PAYMENT ]
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="payment-list-title">
        <PanelHead
          title="SUPPLIER PAYMENT WORKLIST"
          id="payment-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
                placeholder="SEARCH PAYMENT NUMBER"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-supplier">SUPPLIER</label>
            <Select
              id="payment-list-supplier"
              aria-label="Supplier"
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">ALL SUPPLIERS</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-status">STATUS</label>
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
            <label htmlFor="payment-list-prepayment">PREPAYMENT</label>
            <Select
              id="payment-list-prepayment"
              aria-label="Prepayment flag"
              value={prepaymentInput}
              onChange={(event) => setPrepaymentInput(event.target.value)}
            >
              <option value="">ALL</option>
              <option value="false">NOT PREPAYMENT</option>
              <option value="true">PREPAYMENT</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-date-from">FROM</label>
            <Input
              id="payment-list-date-from"
              aria-label="Bank date from"
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="payment-list-date-to">TO</label>
            <Input
              id="payment-list-date-to"
              aria-label="Bank date to"
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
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
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING SUPPLIER PAYMENTS</strong>
            READING THE PAYMENT WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE SUPPLIER PAYMENT LIST COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING PAYMENTS" : "NO SUPPLIER PAYMENTS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO SUPPLIER PAYMENTS HAVE BEEN POSTED YET."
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
              unit="SUPPLIER PAYMENTS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
