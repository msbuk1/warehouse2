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
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatTimestamp } from "@/features/inventory/format";
import { allAccountsQueryOptions, journalQueryOptions } from "@/features/ledger/queries";
import { compareDecimalStrings, formatMoneyGBP } from "@/features/ledger/format";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { customersQueryOptions, paymentMethodsQueryOptions } from "@/features/partners/queries";
import type {
  PartyCreditOut,
  PaymentAllocationOut,
} from "@/features/purchasing/payment-api";
import {
  paymentStatusLabel,
  paymentStatusTone,
} from "@/features/purchasing/payment-constants";
import {
  partyCreditsQueryOptions,
  paymentQueryOptions,
  reversePaymentAndInvalidate,
} from "@/features/purchasing/payment-queries";
import { ApplyCustomerCreditDialog } from "./apply-credit-dialog";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { salesInvoicesQueryOptions } from "./queries";

export interface ReceiptDetailPageProps {
  paymentId: string;
  canReverse: boolean;
  canApply: boolean;
}

function accountLabel(
  accountId: string | null | undefined,
  byId: Map<string, { code: string; name: string }>,
): string {
  if (!accountId) return "—";
  const account = byId.get(accountId);
  return account ? `${account.code} · ${account.name}` : "—";
}

/**
 * Posted customer receipt (feature 17): allocations to sales
 * invoices with CASH / CUSTOMER CREDIT sourcing, the customer
 * credit created from any remainder, and journal links resolved
 * to numbers. Reversal reopens the allocated invoices.
 */
export function ReceiptDetailPage({
  paymentId,
  canReverse,
  canApply,
}: ReceiptDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [applyCreditTarget, setApplyCreditTarget] =
    useState<PartyCreditOut | null>(null);
  const titleId = useId();
  const reasonId = useId();

  const detailQuery = useQuery(paymentQueryOptions(paymentId));
  const payment = detailQuery.data?.data ?? null;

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
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const bankAccountById = useMemo(
    () => new Map((bankAccountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [bankAccountsQuery.data?.data],
  );
  const accountsQuery = useQuery({ ...allAccountsQueryOptions({}), retry: false });
  const accountById = useMemo(
    () => new Map((accountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [accountsQuery.data?.data],
  );
  const invoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      customerId: payment?.customer_id ?? undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(payment?.customer_id),
    retry: false,
  });
  const invoiceById = useMemo(
    () => new Map((invoicesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [invoicesQuery.data?.data],
  );
  const creditQuery = useQuery({
    ...partyCreditsQueryOptions({
      customerId: payment?.customer_id ?? undefined,
      partyType: "CUSTOMER",
      status: "OPEN",
      pageSize: 100,
    }),
    enabled: Boolean(
      payment?.party_credit_id &&
        payment?.customer_id &&
        payment?.status !== "REVERSED",
    ),
    retry: false,
  });
  const creditRow = useMemo(
    () =>
      creditQuery.data?.data.find(
        (row) => row.id === payment?.party_credit_id,
      ) ?? null,
    [creditQuery.data?.data, payment?.party_credit_id],
  );

  const journalQuery = useQuery({
    ...journalQueryOptions(payment?.journal_entry_id ?? ""),
    retry: false,
  });
  const reversalJournalQuery = useQuery({
    ...journalQueryOptions(payment?.reversal_journal_entry_id ?? ""),
    retry: false,
  });

  const handleReverseConfirm = async () => {
    setReverseBusy(true);
    setReverseError(null);
    try {
      const reason = reverseReason.trim();
      await reversePaymentAndInvalidate(queryClient, paymentId, {
        ...(reason ? { reason } : {}),
      });
      setReverseOpen(false);
      setReverseReason("");
      showToast("CUSTOMER RECEIPT REVERSED.");
    } catch (error) {
      setReverseError(apiErrorMessage(error, "THE CUSTOMER RECEIPT COULD NOT BE REVERSED."));
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="CUSTOMER RECEIPT"
          subtitle="LOADING CUSTOMER RECEIPT"
          breadcrumbs={[{ label: "BANKING" }, { label: "CUSTOMER RECEIPTS", to: "/sales/customer-receipts" }, { label: "DOCUMENT" }]}
        />
        <div className="empty-state">
          <strong>LOADING CUSTOMER RECEIPT</strong>
          READING THE RECEIPT.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !payment) {
    return (
      <>
        <PageHeader
          title="CUSTOMER RECEIPT"
          subtitle="THE CUSTOMER RECEIPT COULD NOT BE LOADED"
          breadcrumbs={[{ label: "BANKING" }, { label: "CUSTOMER RECEIPTS", to: "/sales/customer-receipts" }, { label: "DOCUMENT" }]}
        />
        <Panel aria-labelledby="receipt-load-error-title">
          <PanelHead title="CUSTOMER RECEIPT" id="receipt-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(detailQuery.error, "THE CUSTOMER RECEIPT COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/sales/customer-receipts">
                [ BACK TO CUSTOMER RECEIPTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const customer = payment.customer_id ? customerById.get(payment.customer_id) : undefined;
  const method = methodById.get(payment.payment_method_id);
  const isReversed = payment.status === "REVERSED";

  const allocationColumns: DataTableColumn<PaymentAllocationOut>[] = [
    {
      key: "invoice",
      header: "INVOICE #",
      render: (row) => {
        if (!row.sales_invoice_id) return "—";
        const invoice = invoiceById.get(row.sales_invoice_id);
        return invoice ? (
          <Link
            className="row-link"
            to="/sales/sales-invoices/$salesInvoiceId"
            params={{ salesInvoiceId: row.sales_invoice_id }}
          >
            {invoice.document_number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => (row.source_type === "PARTY_CREDIT" ? "CUSTOMER CREDIT" : "CASH"),
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.status === "ACTIVE" ? "default" : "danger"}>{row.status}</StatusPill>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={payment.document_number}
        subtitle={[
          "CUSTOMER RECEIPT",
          paymentStatusLabel(payment.status),
          customer ? `${customer.code} · ${customer.name}` : "—",
          method ? `${method.code} · ${method.name}` : "—",
        ].join(" · ")}
        breadcrumbs={[
          { label: "BANKING" },
          { label: "CUSTOMER RECEIPTS", to: "/sales/customer-receipts" },
          { label: payment.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={paymentStatusTone(payment.status)}>
                {paymentStatusLabel(payment.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/sales/customer-receipts">
              [ BACK ]
            </Link>
            {!isReversed && canReverse ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setReverseError(null);
                  setReverseOpen(true);
                }}
              >
                [ REVERSE ]
              </Button>
            ) : null}
          </>
        }
      />
      {isReversed ? (
        <div className="error-state" role="alert" data-testid="receipt-reversed-notice">
          [!] THIS CUSTOMER RECEIPT HAS BEEN REVERSED
          {payment.reversed_by ? ` BY ${payment.reversed_by}` : ""}
          {payment.reversed_at ? ` ON ${formatTimestamp(payment.reversed_at)}` : "."}{" "}
          ALLOCATED INVOICES ARE REOPENED AND ANY CUSTOMER CREDIT IT CREATED
          IS REVERSED.
          {payment.reversal_reason ? ` REASON: ${payment.reversal_reason}` : ""}
        </div>
      ) : null}
      {payment.is_late ? (
        <div className="error-state" role="alert" data-testid="receipt-late-notice">
          [!] LATE RECEIPT — BANK DATE {payment.document_date} IS PRESERVED;
          POSTED IN ACCOUNTING PERIOD {payment.accounting_date}.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="receipt-detail-allocations-title">
            <PanelHead
              title="ALLOCATIONS"
              id="receipt-detail-allocations-title"
              meta={`${String(payment.allocations.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={allocationColumns}
              rows={payment.allocations}
              getRowKey={(row) => row.id}
              caption="Allocations of this receipt to sales invoices, with cash or held customer-credit sourcing and live or reversed state."
              emptyTitle="NO ALLOCATIONS"
              emptyMessage="THIS RECEIPT SETTLED NO INVOICE DIRECTLY."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {payment.allocations.length === 0
                    ? "NO INVOICE WAS SETTLED BY THIS RECEIPT."
                    : "CASH LINES DRAW ON THIS RECEIPT; CREDIT LINES DRAW ON HELD CUSTOMER CREDIT."}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>CASH ALLOCATED</dt>
                    <dd>{formatMoneyGBP(payment.allocated_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>UNALLOCATED TO CREDIT</dt>
                    <dd data-testid="receipt-unallocated-credit">
                      {formatMoneyGBP(payment.unallocated_amount)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>RECEIPT</dt>
                    <dd data-testid="receipt-amount-total">{formatMoneyGBP(payment.amount)}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {payment.party_credit_id ? (
            <Panel aria-labelledby="receipt-detail-credit-title">
              <PanelHead
                title="CUSTOMER CREDIT CREATED"
                id="receipt-detail-credit-title"
                meta={creditRow ? "HELD" : "CREDIT"}
              />
              <PanelBody>
                <p className="doc-summary-note" data-testid="receipt-credit-created">
                  THE UNALLOCATED REMAINDER OF{" "}
                  {formatMoneyGBP(payment.unallocated_amount)} IS HELD AS
                  CUSTOMER CREDIT ON THIS ACCOUNT.
                  {creditRow ? (
                    <>
                      {" "}
                      REMAINING CREDIT{" "}
                      <strong data-testid="receipt-credit-remaining">
                        {formatMoneyGBP(creditRow.remaining_amount)}
                      </strong>
                      .
                    </>
                  ) : null}{" "}
                  <Link className="row-link" to="/sales/customer-credits">
                    [ VIEW CUSTOMER CASH ALLOCATION ]
                  </Link>
                </p>
                {creditRow &&
                !isReversed &&
                compareDecimalStrings(creditRow.remaining_amount, "0") > 0 ? (
                  canApply ? (
                    <div className="form-actions">
                      <Button
                        variant="primary"
                        data-testid="receipt-apply-credit-open"
                        onClick={() => setApplyCreditTarget(creditRow)}
                      >
                        [ APPLY CREDIT TO OPEN INVOICES ]
                      </Button>
                    </div>
                  ) : (
                    <p className="field-hint">
                      REMAINING CREDIT CAN BE APPLIED TO OPEN INVOICES BY A USER
                      WITH finance:receipt:post.
                    </p>
                  )
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Customer receipt rail">
          <Panel aria-labelledby="receipt-detail-meta-title">
            <PanelHead title="RECEIPT" id="receipt-detail-meta-title" meta="O2C" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CUSTOMER</dt>
                  <dd>{customer ? `${customer.code} · ${customer.name}` : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>PAYMENT METHOD</dt>
                  <dd>{method ? `${method.code} · ${method.name}` : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>REFERENCE</dt>
                  <dd>{payment.reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>BANK / DOCUMENT DATE</dt>
                  <dd>{payment.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>ACCOUNTING DATE</dt>
                  <dd>
                    {payment.accounting_date}
                    {payment.is_late ? <span className="cell-sub"> [!] LATE</span> : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>PREPAYMENT</dt>
                  <dd>{payment.is_prepayment ? "[ PREPAYMENT ]" : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{payment.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>{paymentStatusLabel(payment.status)}</dd>
                </div>
                <div className="kv">
                  <dt>AR ACCOUNT</dt>
                  <dd>{accountLabel(payment.ar_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>BANK ACCOUNT</dt>
                  <dd data-testid="receipt-bank-account-name">
                    {payment.bank_account_id
                      ? (bankAccountById.get(payment.bank_account_id)?.name ??
                        accountLabel(payment.bank_gl_account_id, accountById))
                      : accountLabel(payment.bank_gl_account_id, accountById)}
                  </dd>
                </div>
                <div className="kv">
                  <dt>BANK GL ACCOUNT</dt>
                  <dd>{accountLabel(payment.bank_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>JOURNAL</dt>
                  <dd>
                    {payment.journal_entry_id
                      ? (journalQuery.data?.journal_number ?? "POSTED")
                      : "—"}
                  </dd>
                </div>
                {payment.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>REVERSAL JOURNAL</dt>
                    <dd>{reversalJournalQuery.data?.journal_number ?? "POSTED"}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="receipt-detail-audit-title">
            <PanelHead title="AUDIT TRAIL" id="receipt-detail-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(payment.created_at)} · {payment.created_by}
                  </dd>
                </div>
                {isReversed ? (
                  <div className="kv">
                    <dt>REVERSED</dt>
                    <dd>
                      {formatTimestamp(payment.reversed_at)} · {payment.reversed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UPDATED</dt>
                  <dd>{formatTimestamp(payment.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      {applyCreditTarget ? (
        <ApplyCustomerCreditDialog
          credit={applyCreditTarget}
          onClose={() => setApplyCreditTarget(null)}
        />
      ) : null}

      <Dialog
        open={reverseOpen}
        onClose={() => {
          if (!reverseBusy) {
            setReverseOpen(false);
            setReverseError(null);
          }
        }}
        aria-labelledby={titleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">CONFIRM</span>
            <h2 id={titleId} className="dialog-title">
              REVERSE CUSTOMER RECEIPT
            </h2>
            <p className="dialog-sub">
              {payment.document_number} · {formatMoneyGBP(payment.amount)}
            </p>
            <p className="dialog-sub">
              THE JOURNAL WILL BE REVERSED, ALLOCATIONS REMOVED AND INVOICES
              REOPENED, AND ANY CUSTOMER CREDIT THIS RECEIPT CREATED WILL BE
              REVERSED. THIS CANNOT BE UNDONE HERE.
            </p>
          </div>
          <IconButton
            label="Close reverse dialog"
            size="sm"
            onClick={() => {
              if (!reverseBusy) setReverseOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {reverseError ? (
            <div className="error-state" role="alert">
              [!] {reverseError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={reasonId}>REASON (OPTIONAL)</label>
            <Input
              id={reasonId}
              value={reverseReason}
              autoComplete="off"
              maxLength={500}
              disabled={reverseBusy}
              placeholder="E.G. BANK ERROR"
              onChange={(event) => setReverseReason(event.target.value)}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setReverseOpen(false);
              setReverseError(null);
            }}
            disabled={reverseBusy}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="danger"
            disabled={reverseBusy}
            onClick={() => void handleReverseConfirm()}
          >
            {reverseBusy ? "[ REVERSING ... ]" : "[ REVERSE RECEIPT ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
