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
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import type { PaymentRunListOut } from "./api";
import {
  PAYMENT_RUN_PAGE_SIZE,
  PAYMENT_RUN_STATUS_FILTER_OPTIONS,
  paymentRunStatusLabel,
  paymentRunStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { paymentRunsQueryOptions } from "./queries";

export interface PaymentRunListPageProps {
  canRun: boolean;
}

interface AppliedFilters {
  status: string;
  bankAccountId: string;
  supplierId: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  status: "",
  bankAccountId: "",
  supplierId: "",
};

/**
 * Payment-run worklist (feature 24). The list payload carries ids only
 * for bank account / supplier filter, so names resolve from the banking
 * and partners lists (payment-list precedent). `payment_count` is the
 * planned cash-payment count (zero-net suppliers plan none).
 */
export function PaymentRunListPage({ canRun }: PaymentRunListPageProps) {
  const [statusInput, setStatusInput] = useState("");
  const [bankAccountInput, setBankAccountInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    paymentRunsQueryOptions({
      page,
      pageSize: PAYMENT_RUN_PAGE_SIZE,
      status: applied.status || undefined,
      bankAccountId: applied.bankAccountId || undefined,
      supplierId: applied.supplierId || undefined,
    }),
  );
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const bankAccountById = useMemo(
    () => new Map((bankAccountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [bankAccountsQuery.data?.data],
  );
  const suppliersQuery = useQuery({
    ...suppliersQueryOptions({ pageSize: 100 }),
    retry: false,
  });

  const columns: DataTableColumn<PaymentRunListOut>[] = [
    {
      key: "documentNumber",
      header: t("payment-runs.run", "Run #"),
      render: (row) => (
        <Link
          className="row-link"
          to="/purchasing/payment-runs/$paymentRunId"
          params={{ paymentRunId: row.id }}
          aria-label={t(
            "common.open-document-number",
            "Open {documentNumber}",
            { documentNumber: row.document_number },
          )}
        >
          <span className="sku">{row.document_number}</span>
        </Link>
      ),
    },
    {
      key: "bankAccount",
      header: t("common.bank-account", "Bank account"),
      render: (row) => bankAccountById.get(row.bank_account_id)?.name ?? "—",
    },
    {
      key: "runDate",
      header: t("payment-runs.run-date", "Run date"),
      render: (row) => row.run_date,
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={paymentRunStatusTone(row.status)}>
          {paymentRunStatusLabel(row.status, row.status_label)}
        </StatusPill>
      ),
    },
    {
      key: "paymentCount",
      header: t("payment-runs.payments", "Payments"),
      numeric: true,
      render: (row) => `${row.payment_count}`,
    },
    {
      key: "totalCash",
      header: t("payment-runs.cash-to-pay", "Cash to pay"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.total_cash_amount),
    },
    {
      key: "createdAt",
      header: t("common.created", "Created"),
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title={t("payment-runs.payment-runs", "Payment runs")}
        subtitle={t(
          "payment-runs.purchase-to-pay-reviewed-batches-with-bacs",
          "Purchase to pay · Reviewed batches with BACS output",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("payment-runs.payment-runs", "Payment runs") }]}
        actions={
          canRun ? (
            <Link className="btn btn-primary" to="/purchasing/payment-runs/new">
              {t("payment-runs.new-payment-run", "New payment run")}
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="payment-run-list-title">
        <PanelHead
          title={t("payment-runs.payment-run-worklist", "Payment run worklist")}
          id="payment-run-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("payment-runs.payment-run-filters", "Payment run filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              status: statusInput,
              bankAccountId: bankAccountInput,
              supplierId: supplierInput,
            });
          }}
        >
          <div className="filter-field">
            <label htmlFor="payment-run-list-status">{t("common.status", "Status")}</label>
            <Select
              id="payment-run-list-status"
              aria-label={t("payment-runs.payment-run-status", "Payment run status")}
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {PAYMENT_RUN_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-run-list-bank-account">{t("common.bank-account", "Bank account")}</label>
            <Select
              id="payment-run-list-bank-account"
              aria-label={t("common.bank-account", "Bank account")}
              value={bankAccountInput}
              onChange={(event) => setBankAccountInput(event.target.value)}
            >
              <option value="">{t("payment-runs.all-bank-accounts", "All bank accounts")}</option>
              {(bankAccountsQuery.data?.data ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-run-list-supplier">{t("common.supplier", "Supplier")}</label>
            <Select
              id="payment-run-list-supplier"
              aria-label={t("common.supplier", "Supplier")}
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">{t("common.all-suppliers", "All suppliers")}</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setBankAccountInput("");
                setSupplierInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("payment-runs.loading-payment-runs", "Loading payment runs")}</strong>
            {t("payment-runs.reading-the-payment-run-worklist", "Reading the payment run worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("payment-runs.the-payment-run-list-could-not-be", "The payment run list could not be loaded."))}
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
              "payment-runs.payment-runs-with-bank-account-run-date",
              "Payment runs with bank account, run date, status, planned payment count and cash total.",
            )}
            emptyTitle={filterActive ? t("payment-runs.no-matching-runs", "No matching runs") : t("payment-runs.no-payment-runs", "No payment runs")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "payment-runs.no-payment-runs-have-been-proposed-yet",
                  "No payment runs have been proposed yet.",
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
              unit={t("payment-runs.payment-runs-2", "payment runs")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
