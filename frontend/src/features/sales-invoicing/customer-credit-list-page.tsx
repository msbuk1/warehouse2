import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { compareDecimalStrings, formatMoneyGBP } from "@/features/ledger/format";
import { customersQueryOptions } from "@/features/partners/queries";
import type { PartyCreditOut } from "@/features/purchasing/payment-api";
import {
  CREDIT_STATUS_FILTER_OPTIONS,
  creditStatusTone,
} from "@/features/purchasing/payment-constants";
import {
  partyCreditsQueryOptions,
  paymentsQueryOptions,
} from "@/features/purchasing/payment-queries";
import { t } from "@/lib/labels";
import { ApplyCustomerCreditDialog } from "./apply-credit-dialog";
import { CREDIT_PAGE_SIZE } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";

export interface CustomerCreditListPageProps {
  canApply: boolean;
}

/**
 * Held customer credit (feature 17, DEC-17): unallocated receipt
 * remainders and credit-note excess held on the customer account, and
 * the place to reconcile them against open sales invoices. The shared
 * apply dialog applies oldest invoices first or targets one named
 * invoice, using the server-derived invoice open balances.
 */
export function CustomerCreditListPage({ canApply }: CustomerCreditListPageProps) {
  const [customerInput, setCustomerInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [appliedCustomer, setAppliedCustomer] = useState("");
  const [appliedStatus, setAppliedStatus] = useState("");
  const [page, setPage] = useState(1);
  const [applyCredit, setApplyCredit] = useState<PartyCreditOut | null>(null);

  const query = useQuery(
    partyCreditsQueryOptions({
      page,
      pageSize: CREDIT_PAGE_SIZE,
      customerId: appliedCustomer || undefined,
      partyType: "CUSTOMER",
      status: appliedStatus || undefined,
    }),
  );
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerById = useMemo(
    () => new Map((customersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [customersQuery.data?.data],
  );
  const receiptsListQuery = useQuery({
    ...paymentsQueryOptions({ paymentType: "RECEIPT", pageSize: 100 }),
    retry: false,
  });
  const receiptNumberById = useMemo(
    () =>
      new Map(
        (receiptsListQuery.data?.data ?? []).map((row) => [row.id, row.document_number]),
      ),
    [receiptsListQuery.data?.data],
  );

  const columns: DataTableColumn<PartyCreditOut>[] = [
    {
      key: "customer",
      header: t("common.customer", "Customer"),
      render: (row) => {
        const customer = row.customer_id ? customerById.get(row.customer_id) : undefined;
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => <StatusPill tone={creditStatusTone(row.status)}>{row.status}</StatusPill>,
    },
    {
      key: "amount",
      header: t("sales-invoicing.held", "Held"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "applied",
      header: t("common.allocated", "Allocated"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.applied_amount),
    },
    {
      key: "remaining",
      header: t("sales-invoicing.remaining", "Remaining"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.remaining_amount),
    },
    {
      key: "origin",
      header: t("sales-invoicing.origin", "Origin"),
      render: (row) => {
        if (!row.source_payment_id) return row.reference ?? "—";
        const number = receiptNumberById.get(row.source_payment_id);
        return number ? (
          <Link
            className="row-link"
            to="/sales/customer-receipts/$paymentId"
            params={{ paymentId: row.source_payment_id }}
          >
            {number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "created",
      header: t("common.created", "Created"),
      render: (row) => row.created_at.slice(0, 10),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) =>
        canApply && row.status === "OPEN" && compareDecimalStrings(row.remaining_amount, "0") > 0 ? (
          <button
            type="button"
            className="row-action"
            onClick={() => setApplyCredit(row)}
            aria-label={t(
              "sales-invoicing.allocate-cash-of-remaining-amount",
              "Allocate cash of {remainingAmount}",
              { remainingAmount: formatMoneyGBP(row.remaining_amount) },
            )}
          >
            {t("sales-invoicing.allocate-to-invoice", "Allocate to invoice")}
          </button>
        ) : (
          "—"
        ),
    },
  ];

  const filterActive = appliedCustomer !== "" || appliedStatus !== "";

  return (
    <>
      <PageHeader
        title={t("sales-invoicing.customer-cash-allocation", "Customer cash allocation")}
        subtitle={t(
          "sales-invoicing.order-to-cash-allocate-unallocated-receipt-cash",
          "Order to cash · Allocate unallocated receipt cash or credit-note excess against open invoices",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("sales-invoicing.customer-cash-allocation", "Customer cash allocation") }]}
      />
      <Panel aria-labelledby="customer-credit-list-title">
        <PanelHead
          title={t("sales-invoicing.customer-cash-on-account", "Customer cash on account")}
          id="customer-credit-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("sales-invoicing.customer-cash-allocation-filters", "Customer cash allocation filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedCustomer(customerInput);
            setAppliedStatus(statusInput);
          }}
        >
          <div className="filter-field">
            <label htmlFor="customer-credit-list-customer">{t("common.customer", "Customer")}</label>
            <Select
              id="customer-credit-list-customer"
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
            <label htmlFor="customer-credit-list-status">{t("common.status", "Status")}</label>
            <Select
              id="customer-credit-list-status"
              aria-label={t("sales-invoicing.cash-on-account-status", "Cash on account status")}
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {CREDIT_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setCustomerInput("");
                setStatusInput("");
                setAppliedCustomer("");
                setAppliedStatus("");
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("sales-invoicing.loading-customer-cash-allocation", "Loading customer cash allocation")}</strong>
            {t(
              "sales-invoicing.reading-cash-held-on-customer-accounts",
              "Reading cash held on customer accounts.",
            )}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "sales-invoicing.the-customer-cash-allocation-could-not-be",
                "The customer cash allocation could not be loaded.",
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
              "sales-invoicing.customer-cash-held-on-account-with-held",
              "Customer cash held on account, with held, allocated and remaining amounts, origin and status.",
            )}
            emptyTitle={filterActive ? t("sales-invoicing.no-matching-cash-on-account", "No matching cash on account") : t("sales-invoicing.no-cash-on-account", "No cash on account")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "sales-invoicing.unallocated-receipt-remainders-and-credit-note-excess",
                  "Unallocated receipt remainders and credit-note excess appear here as cash on account.",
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
              unit={t("sales-invoicing.customer-cash-balances", "customer cash balances")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      {applyCredit ? (
        <ApplyCustomerCreditDialog
          credit={applyCredit}
          onClose={() => setApplyCredit(null)}
        />
      ) : null}
    </>
  );
}
