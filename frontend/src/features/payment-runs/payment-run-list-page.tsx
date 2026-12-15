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
      header: "RUN #",
      render: (row) => (
        <Link
          className="row-link"
          to="/purchasing/payment-runs/$paymentRunId"
          params={{ paymentRunId: row.id }}
          aria-label={`Open ${row.document_number}`}
        >
          <span className="sku">{row.document_number}</span>
        </Link>
      ),
    },
    {
      key: "bankAccount",
      header: "BANK ACCOUNT",
      render: (row) => bankAccountById.get(row.bank_account_id)?.name ?? "—",
    },
    {
      key: "runDate",
      header: "RUN DATE",
      render: (row) => row.run_date,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={paymentRunStatusTone(row.status)}>
          {paymentRunStatusLabel(row.status, row.status_label)}
        </StatusPill>
      ),
    },
    {
      key: "paymentCount",
      header: "PAYMENTS",
      numeric: true,
      render: (row) => `[ ${row.payment_count} ]`,
    },
    {
      key: "totalCash",
      header: "CASH TO PAY",
      numeric: true,
      render: (row) => formatMoneyGBP(row.total_cash_amount),
    },
    {
      key: "createdAt",
      header: "CREATED",
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="PAYMENT RUNS"
        subtitle="PURCHASE TO PAY · REVIEWED BATCHES WITH BACS OUTPUT"
        breadcrumbs={[{ label: "PURCHASING" }, { label: "PAYMENT RUNS" }]}
        actions={
          canRun ? (
            <Link className="btn btn-primary" to="/purchasing/payment-runs/new">
              [ NEW PAYMENT RUN ]
            </Link>
          ) : null
        }
      />
      <Panel aria-labelledby="payment-run-list-title">
        <PanelHead
          title="PAYMENT RUN WORKLIST"
          id="payment-run-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Payment run filters"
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
            <label htmlFor="payment-run-list-status">STATUS</label>
            <Select
              id="payment-run-list-status"
              aria-label="Payment run status"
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
            <label htmlFor="payment-run-list-bank-account">BANK ACCOUNT</label>
            <Select
              id="payment-run-list-bank-account"
              aria-label="Bank account"
              value={bankAccountInput}
              onChange={(event) => setBankAccountInput(event.target.value)}
            >
              <option value="">ALL BANK ACCOUNTS</option>
              {(bankAccountsQuery.data?.data ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="payment-run-list-supplier">SUPPLIER</label>
            <Select
              id="payment-run-list-supplier"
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
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setBankAccountInput("");
                setSupplierInput("");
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
            <strong>LOADING PAYMENT RUNS</strong>
            READING THE PAYMENT RUN WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE PAYMENT RUN LIST COULD NOT BE LOADED.")}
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
            caption="Payment runs with bank account, run date, status, planned payment count and cash total."
            emptyTitle={filterActive ? "NO MATCHING RUNS" : "NO PAYMENT RUNS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO PAYMENT RUNS HAVE BEEN PROPOSED YET."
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
              unit="PAYMENT RUNS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
