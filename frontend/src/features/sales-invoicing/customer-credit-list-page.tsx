import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { compareDecimalStrings, formatMoneyGBP } from "@/features/ledger/format";
import { customersQueryOptions } from "@/features/partners/queries";
import type { PartyCreditOut } from "@/features/purchasing/payment-api";
import {
  CREDIT_STATUS_FILTER_OPTIONS,
  creditStatusTone,
  isValidMoneyAmount,
} from "@/features/purchasing/payment-constants";
import {
  applyPartyCreditAndInvalidate,
  partyCreditsQueryOptions,
  paymentsQueryOptions,
} from "@/features/purchasing/payment-queries";
import { CREDIT_PAGE_SIZE, invoiceStatusLabel, invoiceStatusTone } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { salesInvoicesQueryOptions } from "./queries";

export interface CustomerCreditListPageProps {
  canApply: boolean;
}

/**
 * Held customer credit (feature 17, DEC-17): unapplied receipt
 * remainders and credit-note excess held on the customer account.
 * [ APPLY ] settles one open sales invoice from a named credit row
 * through the generalized party-credit apply endpoint (mirrors the
 * supplier-credit apply flow). Balances are the server-derived
 * invoice open balances.
 */
export function CustomerCreditListPage({ canApply }: CustomerCreditListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [customerInput, setCustomerInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [appliedCustomer, setAppliedCustomer] = useState("");
  const [appliedStatus, setAppliedStatus] = useState("");
  const [page, setPage] = useState(1);
  const [applyCredit, setApplyCredit] = useState<PartyCreditOut | null>(null);
  const [applyInvoiceId, setApplyInvoiceId] = useState("");
  const [applyAmount, setApplyAmount] = useState("");
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const applyTitleId = useId();
  const applyInvoiceSelectId = useId();
  const applyAmountId = useId();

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

  const applyCustomerId = applyCredit?.customer_id ?? "";
  const applyInvoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      customerId: applyCustomerId || undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(applyCredit && applyCustomerId),
    retry: false,
  });
  const applyOpenInvoices = useMemo(
    () =>
      (applyInvoicesQuery.data?.data ?? []).filter(
        (row) =>
          (row.status === "ISSUED" || row.status === "PARTIALLY_PAID") &&
          compareDecimalStrings(row.open_balance, "0") > 0,
      ),
    [applyInvoicesQuery.data?.data],
  );
  const selectedApplyInvoice = applyOpenInvoices.find((row) => row.id === applyInvoiceId);
  const applyAmountValid = isValidMoneyAmount(applyAmount);
  const applyOverCredit =
    applyAmountValid &&
    applyCredit !== null &&
    compareDecimalStrings(applyAmount.trim(), applyCredit.remaining_amount) > 0;
  const applyOverBalance =
    applyAmountValid &&
    selectedApplyInvoice !== undefined &&
    compareDecimalStrings(applyAmount.trim(), selectedApplyInvoice.open_balance) > 0;
  const canApplySubmit =
    Boolean(applyCredit) &&
    Boolean(selectedApplyInvoice) &&
    applyAmountValid &&
    !applyOverCredit &&
    !applyOverBalance &&
    !applyBusy;

  const openApply = (credit: PartyCreditOut) => {
    setApplyCredit(credit);
    setApplyInvoiceId("");
    setApplyAmount("");
    setApplyError(null);
  };

  const handleApplyConfirm = async () => {
    if (!applyCredit || !canApplySubmit) return;
    setApplyBusy(true);
    setApplyError(null);
    try {
      await applyPartyCreditAndInvalidate(queryClient, applyCredit.id, {
        sales_invoice_id: applyInvoiceId,
        amount: applyAmount.trim(),
      });
      showToast(`CREDIT APPLIED. ${formatMoneyGBP(applyAmount.trim())} SETTLED THE INVOICE.`);
      setApplyCredit(null);
    } catch (error) {
      setApplyError(apiErrorMessage(error, "THE CREDIT COULD NOT BE APPLIED."));
    } finally {
      setApplyBusy(false);
    }
  };

  const columns: DataTableColumn<PartyCreditOut>[] = [
    {
      key: "customer",
      header: "CUSTOMER",
      render: (row) => {
        const customer = row.customer_id ? customerById.get(row.customer_id) : undefined;
        return customer ? `${customer.code} · ${customer.name}` : "—";
      },
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => <StatusPill tone={creditStatusTone(row.status)}>{row.status}</StatusPill>,
    },
    {
      key: "amount",
      header: "HELD",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "applied",
      header: "APPLIED",
      numeric: true,
      render: (row) => formatMoneyGBP(row.applied_amount),
    },
    {
      key: "remaining",
      header: "REMAINING",
      numeric: true,
      render: (row) => formatMoneyGBP(row.remaining_amount),
    },
    {
      key: "origin",
      header: "ORIGIN",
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
      header: "CREATED",
      render: (row) => row.created_at.slice(0, 10),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) =>
        canApply && row.status === "OPEN" && compareDecimalStrings(row.remaining_amount, "0") > 0 ? (
          <button
            type="button"
            className="row-action"
            onClick={() => openApply(row)}
            aria-label={`Apply credit of ${formatMoneyGBP(row.remaining_amount)}`}
          >
            [ APPLY ]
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
        title="CUSTOMER CREDITS"
        subtitle="ORDER TO CASH · MONEY HELD ON CUSTOMER ACCOUNT UNTIL APPLIED"
        breadcrumbs={[{ label: "SALES" }, { label: "CUSTOMER CREDITS" }]}
      />
      <Panel aria-labelledby="customer-credit-list-title">
        <PanelHead
          title="CUSTOMER CREDIT BALANCES"
          id="customer-credit-list-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Customer credit filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedCustomer(customerInput);
            setAppliedStatus(statusInput);
          }}
        >
          <div className="filter-field">
            <label htmlFor="customer-credit-list-customer">CUSTOMER</label>
            <Select
              id="customer-credit-list-customer"
              aria-label="Customer"
              value={customerInput}
              onChange={(event) => setCustomerInput(event.target.value)}
            >
              <option value="">ALL CUSTOMERS</option>
              {(customersQuery.data?.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.code} · {customer.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="customer-credit-list-status">STATUS</label>
            <Select
              id="customer-credit-list-status"
              aria-label="Credit status"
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
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setCustomerInput("");
                setStatusInput("");
                setAppliedCustomer("");
                setAppliedStatus("");
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING CUSTOMER CREDITS</strong>
            READING CREDIT HELD ON CUSTOMER ACCOUNTS.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(query.error, "THE CUSTOMER CREDIT LIST COULD NOT BE LOADED.")}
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
            caption="Customer credit held on account, with held, applied and remaining amounts, origin and status."
            emptyTitle={filterActive ? "NO MATCHING CREDITS" : "NO CUSTOMER CREDITS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "UNALLOCATED RECEIPT REMAINDERS AND CREDIT-NOTE EXCESS APPEAR HERE AS HELD CREDIT."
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
              unit="CUSTOMER CREDITS"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog
        open={applyCredit !== null}
        onClose={() => {
          if (!applyBusy) {
            setApplyCredit(null);
            setApplyError(null);
          }
        }}
        aria-labelledby={applyTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">APPLY CREDIT</span>
            <h2 id={applyTitleId} className="dialog-title">
              APPLY CUSTOMER CREDIT
            </h2>
            <p className="dialog-sub">
              {applyCredit
                ? `${formatMoneyGBP(applyCredit.remaining_amount)} REMAINING · ${formatMoneyGBP(applyCredit.applied_amount)} ALREADY APPLIED`
                : ""}
            </p>
            <p className="dialog-sub">
              SETTLES THE CHOSEN OPEN INVOICE FROM THIS CREDIT ROW. NO JOURNAL
              POSTS — THE MONEY ARRIVED WHEN THE CREDIT WAS CREATED.
            </p>
          </div>
          <IconButton
            label="Close apply credit dialog"
            size="sm"
            onClick={() => {
              if (!applyBusy) setApplyCredit(null);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {applyError ? (
            <div className="error-state" role="alert">
              [!] {applyError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={applyInvoiceSelectId}>TARGET INVOICE *</label>
            <Select
              id={applyInvoiceSelectId}
              aria-label="Target sales invoice"
              value={applyInvoiceId}
              disabled={applyBusy}
              onChange={(event) => {
                setApplyInvoiceId(event.target.value);
                setApplyError(null);
              }}
            >
              <option value="">
                {applyInvoicesQuery.isPending ? "LOADING OPEN INVOICES" : "SELECT OPEN INVOICE"}
              </option>
              {applyOpenInvoices.map((invoice) => (
                <option key={invoice.id} value={invoice.id}>
                  {invoice.document_number} · {formatMoneyGBP(invoice.open_balance)} OPEN ·{" "}
                  {invoiceStatusLabel(invoice.status)}
                </option>
              ))}
            </Select>
            {selectedApplyInvoice ? (
              <p className="field-hint" data-testid="apply-customer-credit-open-balance">
                OPEN BALANCE {formatMoneyGBP(selectedApplyInvoice.open_balance)} · STATUS{" "}
                <StatusPill tone={invoiceStatusTone(selectedApplyInvoice.status)}>
                  {invoiceStatusLabel(selectedApplyInvoice.status)}
                </StatusPill>
              </p>
            ) : applyCredit && applyOpenInvoices.length === 0 && !applyInvoicesQuery.isPending ? (
              <p className="field-error">[ ! ] NO OPEN INVOICES FOR THIS CUSTOMER</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor={applyAmountId}>AMOUNT TO APPLY *</label>
            <Input
              id={applyAmountId}
              aria-label="Amount to apply"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={applyAmount}
              autoComplete="off"
              placeholder="0.00"
              disabled={applyBusy}
              aria-invalid={
                applyAmount.trim() !== "" && (!applyAmountValid || applyOverCredit || applyOverBalance)
                  ? true
                  : undefined
              }
              onChange={(event) => setApplyAmount(event.target.value)}
            />
            {applyAmount.trim() !== "" && !applyAmountValid ? (
              <p className="field-error">[ ! ] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS</p>
            ) : applyOverCredit ? (
              <p className="field-error">
                [!] ABOVE THIS CREDIT ROW&apos;S REMAINING{" "}
                {formatMoneyGBP(applyCredit?.remaining_amount ?? "0")}
              </p>
            ) : applyOverBalance ? (
              <p className="field-error">
                [!] ABOVE THE INVOICE OPEN BALANCE{" "}
                {formatMoneyGBP(selectedApplyInvoice?.open_balance ?? "0")}
              </p>
            ) : (
              <p className="field-hint">BOUNDED BY THIS CREDIT ROW AND THE INVOICE OPEN BALANCE</p>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setApplyCredit(null);
              setApplyError(null);
            }}
            disabled={applyBusy}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            disabled={!canApplySubmit}
            onClick={() => void handleApplyConfirm()}
          >
            {applyBusy ? "[ APPLYING ... ]" : "[ APPLY CREDIT ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
