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
import { formatMoneyGBP } from "@/features/ledger/format";
import { allAccountsQueryOptions, journalQueryOptions } from "@/features/ledger/queries";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { paymentMethodsQueryOptions, suppliersQueryOptions } from "@/features/partners/queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { purchaseInvoicesQueryOptions } from "./invoice-queries";
import type { PaymentAllocationOut } from "./payment-api";
import {
  paymentStatusLabel,
  paymentStatusTone,
} from "./payment-constants";
import {
  paymentQueryOptions,
  reversePaymentAndInvalidate,
} from "./payment-queries";

export interface PaymentDetailPageProps {
  paymentId: string;
  canReverse: boolean;
}

function accountLabel(
  accountId: string | null,
  byId: Map<string, { code: string; name: string }>,
): string {
  if (!accountId) return "—";
  const account = byId.get(accountId);
  return account ? `${account.code} · ${account.name}` : "—";
}

/**
 * Posted supplier payment (feature 12): header, allocations with
 * invoice references and CASH / CREDIT sourcing, the supplier credit
 * created from any remainder, and journal links resolved to numbers.
 * Corrections use REVERSE — the backend accepts an optional reason,
 * audited on the payment.
 */
export function PaymentDetailPage({ paymentId, canReverse }: PaymentDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const titleId = useId();
  const reasonId = useId();

  const detailQuery = useQuery(paymentQueryOptions(paymentId));
  const payment = detailQuery.data?.data ?? null;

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
    ...purchaseInvoicesQueryOptions({
      supplierId: payment?.supplier_id ?? undefined,
      pageSize: 100,
    }),
    enabled: Boolean(payment?.supplier_id),
    retry: false,
  });
  const invoiceById = useMemo(
    () => new Map((invoicesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [invoicesQuery.data?.data],
  );

  const journalQuery = useQuery({
    ...journalQueryOptions(payment?.journal_entry_id ?? ""),
    retry: false,
  });
  const journal = journalQuery.data ?? null;
  const reversalJournalQuery = useQuery({
    ...journalQueryOptions(payment?.reversal_journal_entry_id ?? ""),
    retry: false,
  });
  const reversalJournal = reversalJournalQuery.data ?? null;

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
      showToast("SUPPLIER PAYMENT REVERSED.");
    } catch (error) {
      setReverseError(
        apiErrorMessage(error, "THE SUPPLIER PAYMENT COULD NOT BE REVERSED."),
      );
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="SUPPLIER PAYMENT"
          subtitle="LOADING SUPPLIER PAYMENT"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "SUPPLIER PAYMENTS", to: "/purchasing/supplier-payments" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING SUPPLIER PAYMENT</strong>
          READING THE PAYMENT.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !payment) {
    return (
      <>
        <PageHeader
          title="SUPPLIER PAYMENT"
          subtitle="THE SUPPLIER PAYMENT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "SUPPLIER PAYMENTS", to: "/purchasing/supplier-payments" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="payment-load-error-title">
          <PanelHead title="SUPPLIER PAYMENT" id="payment-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE SUPPLIER PAYMENT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/supplier-payments">
                [ BACK TO SUPPLIER PAYMENTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const supplier = payment.supplier_id ? supplierById.get(payment.supplier_id) : undefined;
  const method = methodById.get(payment.payment_method_id);
  const isReversed = payment.status === "REVERSED";

  const allocationColumns: DataTableColumn<PaymentAllocationOut>[] = [
    {
      key: "invoice",
      header: "INVOICE #",
      render: (row) => {
        if (!row.purchase_invoice_id) return "—";
        const invoice = invoiceById.get(row.purchase_invoice_id);
        return invoice ? (
          <Link
            className="row-link"
            to="/purchasing/purchase-invoices/$purchaseInvoiceId"
            params={{ purchaseInvoiceId: row.purchase_invoice_id }}
          >
            {invoice.document_number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "supplierRef",
      header: "SUPPLIER REF",
      render: (row) =>
        row.purchase_invoice_id
          ? (invoiceById.get(row.purchase_invoice_id)?.invoice_reference ?? "—")
          : "—",
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) =>
        row.source_type === "PARTY_CREDIT" ? "SUPPLIER CREDIT" : "CASH",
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
        <StatusPill tone={row.status === "ACTIVE" ? "default" : "danger"}>
          {row.status}
        </StatusPill>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={payment.document_number}
        subtitle={[
          "SUPPLIER PAYMENT",
          paymentStatusLabel(payment.status),
          supplier ? `${supplier.code} · ${supplier.name}` : "—",
          method ? `${method.code} · ${method.name}` : "—",
        ].join(" · ")}
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "SUPPLIER PAYMENTS", to: "/purchasing/supplier-payments" },
          { label: payment.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={paymentStatusTone(payment.status)}>
                {paymentStatusLabel(payment.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/purchasing/supplier-payments">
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
        <div className="error-state" role="alert" data-testid="payment-reversed-notice">
          [!] THIS SUPPLIER PAYMENT HAS BEEN REVERSED
          {payment.reversed_by ? ` BY ${payment.reversed_by}` : ""}
          {payment.reversed_at ? ` ON ${formatTimestamp(payment.reversed_at)}` : "."}
          {" "}ALLOCATED INVOICES ARE REOPENED AND ANY SUPPLIER CREDIT IT
          CREATED IS REVERSED.
          {payment.reversal_reason ? ` REASON: ${payment.reversal_reason}` : ""}
        </div>
      ) : null}
      {payment.is_late ? (
        <div className="error-state" role="alert" data-testid="payment-late-notice">
          [!] LATE PAYMENT — BANK DATE {payment.document_date} IS PRESERVED;
          POSTED IN ACCOUNTING PERIOD {payment.accounting_date}.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-detail-allocations-title">
            <PanelHead
              title="ALLOCATIONS"
              id="payment-detail-allocations-title"
              meta={`${String(payment.allocations.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={allocationColumns}
              rows={payment.allocations}
              getRowKey={(row) => row.id}
              caption="Allocations of this payment to supplier invoices, with cash or held-credit sourcing and live or reversed state."
              emptyTitle="NO ALLOCATIONS"
              emptyMessage="THIS PAYMENT SETTLED NO INVOICE DIRECTLY."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {payment.allocations.length === 0
                    ? "NO INVOICE WAS SETTLED BY THIS PAYMENT."
                    : "CASH LINES DRAW ON THIS PAYMENT; CREDIT LINES DRAW ON HELD SUPPLIER CREDIT."}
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
                    <dd data-testid="payment-unallocated-credit">
                      {formatMoneyGBP(payment.unallocated_amount)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>PAYMENT</dt>
                    <dd data-testid="payment-amount-total">
                      {formatMoneyGBP(payment.amount)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {payment.party_credit_id ? (
            <Panel aria-labelledby="payment-detail-credit-title">
              <PanelHead title="SUPPLIER CREDIT CREATED" id="payment-detail-credit-title" meta="HELD" />
              <PanelBody>
                <p className="doc-summary-note" data-testid="payment-credit-created">
                  THE UNALLOCATED REMAINDER OF{" "}
                  {formatMoneyGBP(payment.unallocated_amount)} IS HELD AS
                  SUPPLIER CREDIT ON THIS ACCOUNT.{" "}
                  <Link className="row-link" to="/purchasing/supplier-credits">
                    [ VIEW SUPPLIER CREDITS ]
                  </Link>
                </p>
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Supplier payment rail">
          <Panel aria-labelledby="payment-detail-meta-title">
            <PanelHead title="PAYMENT" id="payment-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>SUPPLIER</dt>
                  <dd>{supplier ? `${supplier.code} · ${supplier.name}` : "—"}</dd>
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
                  <dt>LATE</dt>
                  <dd>{payment.is_late ? "[ LATE ]" : "—"}</dd>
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
                  <dt>AP ACCOUNT</dt>
                  <dd>{accountLabel(payment.ap_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>BANK ACCOUNT</dt>
                  <dd data-testid="payment-bank-account-name">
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
                      ? (journal?.journal_number ?? "POSTED")
                      : "—"}
                  </dd>
                </div>
                {payment.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>REVERSAL JOURNAL</dt>
                    <dd>{reversalJournal?.journal_number ?? "POSTED"}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="payment-detail-audit-title">
            <PanelHead title="AUDIT TRAIL" id="payment-detail-audit-title" meta="EVENTS" />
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
                      {formatTimestamp(payment.reversed_at)} ·{" "}
                      {payment.reversed_by ?? "—"}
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
              REVERSE SUPPLIER PAYMENT
            </h2>
            <p className="dialog-sub">
              {payment.document_number} · {formatMoneyGBP(payment.amount)}
            </p>
            <p className="dialog-sub">
              THE JOURNAL WILL BE REVERSED, ALLOCATIONS REMOVED AND INVOICES
              REOPENED, AND ANY SUPPLIER CREDIT THIS PAYMENT CREATED WILL BE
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
              placeholder="E.G. PAID DOUBLE"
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
            {reverseBusy ? "[ REVERSING ... ]" : "[ REVERSE PAYMENT ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
