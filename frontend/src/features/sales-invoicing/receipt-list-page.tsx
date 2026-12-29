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
import { t } from "@/lib/labels";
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
      header: t("sales-invoicing.receipt", "Receipt #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => {
        const customer = row.customer_id ? customerById.get(row.customer_id) : undefined;
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    {
      key: "method",
      header: t("sales-invoicing.method", "Method"),
      render: (row) => {
        const method = methodById.get(row.payment_method_id);
        return method ? `${method.code} · ${method.name}` : "—";
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={paymentStatusTone(row.status)}>
          {paymentStatusLabel(row.status)}
        </StatusPill>
      ),
    },
    { key: "documentDate", header: t("sales-invoicing.bank-date", "Bank date"), render: (row) => row.document_date },
    {
      key: "accountingDate",
      header: t("common.accounting-date", "Accounting date"),
      render: (row) => (
        <>
          {row.accounting_date}
          {row.is_late ? <span className="cell-sub"> {t("sales-invoicing.late", "Late")}</span> : null}
        </>
      ),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "allocated",
      header: t("common.allocated", "Allocated"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocated_amount),
    },
    {
      key: "unallocated",
      header: t("sales-invoicing.to-credit", "To credit"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unallocated_amount),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/customer-receipts/$paymentId"
          params={{ paymentId: row.id }}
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

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title={t("sales-invoicing.customer-receipts", "Customer receipts")}
        subtitle={t(
          "sales-invoicing.order-to-cash-money-in-from-customers",
          "Order to cash · Money in from customers with allocations",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("sales-invoicing.customer-receipts", "Customer receipts") }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/customer-receipts/new">
              {t("sales-invoicing.new-receipt", "New receipt")}
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="receipt-list-title">
        <PanelHead
          title={t("sales-invoicing.customer-receipt-worklist", "Customer receipt worklist")}
          id="receipt-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("sales-invoicing.customer-receipt-filters", "Customer receipt filters")}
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
              {t("sales-invoicing.search-customer-receipts", "Search customer receipts")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="receipt-list-search"
                type="search"
                placeholder={t("sales-invoicing.search-receipt-number", "Search receipt number")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <label htmlFor="receipt-list-customer">{t("common.customer", "Customer")}</label>
            <Select
              id="receipt-list-customer"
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
            <label htmlFor="receipt-list-status">{t("common.status", "Status")}</label>
            <Select
              id="receipt-list-status"
              aria-label={t("sales-invoicing.receipt-status", "Receipt status")}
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
            <label htmlFor="receipt-list-date-from">{t("common.from", "From")}</label>
            <Input
              id="receipt-list-date-from"
              aria-label={t("sales-invoicing.bank-date-from", "Bank date from")}
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="receipt-list-date-to">{t("common.to", "To")}</label>
            <Input
              id="receipt-list-date-to"
              aria-label={t("sales-invoicing.bank-date-to", "Bank date to")}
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
                setDateFromInput("");
                setDateToInput("");
                setApplied({ search: "", customerId: "", status: "", dateFrom: "", dateTo: "" });
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("sales-invoicing.loading-customer-receipts", "Loading customer receipts")}</strong>
            {t("sales-invoicing.reading-the-receipt-worklist", "Reading the receipt worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "sales-invoicing.the-customer-receipt-list-could-not-be",
                "The customer receipt list could not be loaded.",
              ))}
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
              "sales-invoicing.customer-receipts-with-customer-payment-method-status",
              "Customer receipts with customer, payment method, status, bank and accounting dates and allocated and credit amounts.",
            )}
            emptyTitle={filterActive ? t("sales-invoicing.no-matching-receipts", "No matching receipts") : t("sales-invoicing.no-customer-receipts", "No customer receipts")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "sales-invoicing.no-customer-receipts-have-been-posted-yet",
                  "No customer receipts have been posted yet.",
                )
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
              unit={t("sales-invoicing.customer-receipts-2", "customer receipts")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
