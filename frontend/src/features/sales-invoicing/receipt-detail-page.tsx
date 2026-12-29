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
import { t, tx } from "@/lib/labels";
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
      showToast(t("sales-invoicing.customer-receipt-reversed", "Customer receipt reversed."));
    } catch (error) {
      setReverseError(apiErrorMessage(error, t(
        "sales-invoicing.the-customer-receipt-could-not-be-reversed",
        "The customer receipt could not be reversed.",
      )));
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.customer-receipt", "Customer receipt")}
          subtitle={t("sales-invoicing.loading-customer-receipt", "Loading customer receipt")}
          breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("sales-invoicing.customer-receipts", "Customer receipts"), to: "/sales/customer-receipts" }, { label: t("common.document", "Document") }]}
        />
        <div className="empty-state">
          <strong>{t("sales-invoicing.loading-customer-receipt", "Loading customer receipt")}</strong>
          {t("sales-invoicing.reading-the-receipt", "Reading the receipt.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !payment) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.customer-receipt", "Customer receipt")}
          subtitle={t(
            "sales-invoicing.the-customer-receipt-could-not-be-loaded",
            "The customer receipt could not be loaded",
          )}
          breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("sales-invoicing.customer-receipts", "Customer receipts"), to: "/sales/customer-receipts" }, { label: t("common.document", "Document") }]}
        />
        <Panel aria-labelledby="receipt-load-error-title">
          <PanelHead title={t("sales-invoicing.customer-receipt", "Customer receipt")} id="receipt-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, t(
                "sales-invoicing.the-customer-receipt-could-not-be-loaded-2",
                "The customer receipt could not be loaded.",
              ))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/customer-receipts">
                {t("sales-invoicing.back-to-customer-receipts", "Back to customer receipts")}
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
      header: t("common.invoice", "Invoice #"),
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
      header: t("common.source", "Source"),
      render: (row) => (row.source_type === "PARTY_CREDIT" ? t("sales-invoicing.customer-credit", "Customer credit") : t("common.cash", "Cash")),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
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
          t("sales-invoicing.customer-receipt", "Customer receipt"),
          paymentStatusLabel(payment.status),
          customer ? `${customer.code} · ${customer.name}` : "—",
          method ? `${method.code} · ${method.name}` : "—",
        ].join(" · ")}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("sales-invoicing.customer-receipts", "Customer receipts"), to: "/sales/customer-receipts" },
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
              {t("common.back", "Back")}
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
                {t("common.action-reverse", "Reverse")}
              </Button>
            ) : null}
          </>
        }
      />
      {isReversed ? (
        <div className="error-state" role="alert" data-testid="receipt-reversed-notice">
          {t("sales-invoicing.this-customer-receipt-has-been-reversed-reversed-by", "This customer receipt has been reversed{reversedBy}{reversedAt} Allocated invoices are reopened and any customer credit it created is reversed.", { reversedBy: payment.reversed_by ? ` ${t("sales-invoicing.by-reversed-by", "by {reversedBy}", { reversedBy: payment.reversed_by })}` : "", reversedAt: payment.reversed_at ? ` ${t(
            "sales-invoicing.on-reversed-at",
            "on {reversedAt}.",
            { reversedAt: formatTimestamp(payment.reversed_at) },
          )}` : "." })}
          {payment.reversal_reason ? ` ${t(
            "sales-invoicing.reason-reversal-reason",
            "Reason: {reversalReason}",
            { reversalReason: payment.reversal_reason },
          )}` : ""}
        </div>
      ) : null}
      {payment.is_late ? (
        <div className="error-state" role="alert" data-testid="receipt-late-notice">
          {t(
            "sales-invoicing.late-receipt-bank-date-document-date-is-preserved",
            "Late receipt — bank date {documentDate} is preserved; posted in accounting period {accountingDate}.",
            { documentDate: payment.document_date, accountingDate: payment.accounting_date },
          )}
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="receipt-detail-allocations-title">
            <PanelHead
              title={t("common.allocations", "Allocations")}
              id="receipt-detail-allocations-title"
              meta={t(
                "common.count-lines",
                "{count} lines",
                { count: String(payment.allocations.length).padStart(2, "0") },
              )}
            />
            <DataTable
              columns={allocationColumns}
              rows={payment.allocations}
              getRowKey={(row) => row.id}
              caption={t(
                "sales-invoicing.allocations-of-this-receipt-to-sales-invoices",
                "Allocations of this receipt to sales invoices, with cash or held customer-credit sourcing and live or reversed state.",
              )}
              emptyTitle={t("common.no-allocations", "No allocations")}
              emptyMessage={t(
                "sales-invoicing.this-receipt-settled-no-invoice-directly",
                "This receipt settled no invoice directly.",
              )}
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {payment.allocations.length === 0
                    ? t(
                      "sales-invoicing.no-invoice-was-settled-by-this-receipt",
                      "No invoice was settled by this receipt.",
                    )
                    : t(
                      "sales-invoicing.cash-lines-draw-on-this-receipt-credit",
                      "Cash lines draw on this receipt; credit lines draw on held customer credit.",
                    )}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("sales-invoicing.cash-allocated", "Cash allocated")}</dt>
                    <dd>{formatMoneyGBP(payment.allocated_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("sales-invoicing.unallocated-to-credit", "Unallocated to credit")}</dt>
                    <dd data-testid="receipt-unallocated-credit">
                      {formatMoneyGBP(payment.unallocated_amount)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("sales-invoicing.receipt-2", "Receipt")}</dt>
                    <dd data-testid="receipt-amount-total">{formatMoneyGBP(payment.amount)}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {payment.party_credit_id ? (
            <Panel aria-labelledby="receipt-detail-credit-title">
              <PanelHead
                title={t("sales-invoicing.customer-credit-created", "Customer credit created")}
                id="receipt-detail-credit-title"
                meta={creditRow ? t("sales-invoicing.held", "Held") : t("common.credit", "Credit")}
              />
              <PanelBody>
                <p className="doc-summary-note" data-testid="receipt-credit-created">
                  {t(
                    "sales-invoicing.the-unallocated-remainder-of-unallocated-amount-is-held",
                    "The unallocated remainder of {unallocatedAmount} is held as customer credit on this account.",
                    { unallocatedAmount: formatMoneyGBP(payment.unallocated_amount) },
                  )}
                  {creditRow ? (
                    <>
                      {" "}
                      {tx("sales-invoicing.remaining-credit-remaining-amount", "Remaining credit {remainingAmount}.", { remainingAmount: <strong data-testid="receipt-credit-remaining">
                        {formatMoneyGBP(creditRow.remaining_amount)}
                      </strong> })}
                    </>
                  ) : null}{" "}
                  <Link className="row-link" to="/sales/customer-credits">
                    {t("sales-invoicing.view-customer-cash-allocation", "View customer cash allocation")}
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
                        {t("sales-invoicing.apply-credit-to-open-invoices", "Apply credit to open invoices")}
                      </Button>
                    </div>
                  ) : (
                    <p className="field-hint">
                      {t(
                        "sales-invoicing.remaining-credit-can-be-applied-to-open",
                        "Remaining credit can be applied to open invoices by a user with finance:receipt:post.",
                      )}
                    </p>
                  )
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("sales-invoicing.customer-receipt-rail", "Customer receipt rail")}>
          <Panel aria-labelledby="receipt-detail-meta-title">
            <PanelHead title={t("sales-invoicing.receipt-2", "Receipt")} id="receipt-detail-meta-title" meta="O2C" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.customer", "Customer")}</dt>
                  <dd>{customer ? `${customer.code} · ${customer.name}` : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.payment-method", "Payment method")}</dt>
                  <dd>{method ? `${method.code} · ${method.name}` : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.reference", "Reference")}</dt>
                  <dd>{payment.reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("sales-invoicing.bank-document-date", "Bank / document date")}</dt>
                  <dd>{payment.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.accounting-date", "Accounting date")}</dt>
                  <dd>
                    {payment.accounting_date}
                    {payment.is_late ? <span className="cell-sub"> {t("sales-invoicing.late", "Late")}</span> : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("sales-invoicing.prepayment", "Prepayment")}</dt>
                  <dd>{payment.is_prepayment ? t("sales-invoicing.prepayment", "Prepayment") : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.currency", "Currency")}</dt>
                  <dd>{payment.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>{paymentStatusLabel(payment.status)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("sales-invoicing.ar-account", "AR account")}</dt>
                  <dd>{accountLabel(payment.ar_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.bank-account", "Bank account")}</dt>
                  <dd data-testid="receipt-bank-account-name">
                    {payment.bank_account_id
                      ? (bankAccountById.get(payment.bank_account_id)?.name ??
                        accountLabel(payment.bank_gl_account_id, accountById))
                      : accountLabel(payment.bank_gl_account_id, accountById)}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("sales-invoicing.bank-gl-account", "Bank GL account")}</dt>
                  <dd>{accountLabel(payment.bank_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.journal", "Journal")}</dt>
                  <dd>
                    {payment.journal_entry_id
                      ? (journalQuery.data?.journal_number ?? t("common.posted", "Posted"))
                      : "—"}
                  </dd>
                </div>
                {payment.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>{t("sales-invoicing.reversal-journal", "Reversal journal")}</dt>
                    <dd>{reversalJournalQuery.data?.journal_number ?? t("common.posted", "Posted")}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="receipt-detail-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="receipt-detail-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(payment.created_at)} · {payment.created_by}
                  </dd>
                </div>
                {isReversed ? (
                  <div className="kv">
                    <dt>{t("common.reversed", "Reversed")}</dt>
                    <dd>
                      {formatTimestamp(payment.reversed_at)} · {payment.reversed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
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
            <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
            <h2 id={titleId} className="dialog-title">
              {t("sales-invoicing.reverse-customer-receipt", "Reverse customer receipt")}
            </h2>
            <p className="dialog-sub">
              {payment.document_number} · {formatMoneyGBP(payment.amount)}
            </p>
            <p className="dialog-sub">
              {t(
                "sales-invoicing.the-journal-will-be-reversed-allocations-removed",
                "The journal will be reversed, allocations removed and invoices reopened, and any customer credit this receipt created will be reversed. This cannot be undone here.",
              )}
            </p>
          </div>
          <IconButton
            label={t("sales-invoicing.close-reverse-dialog", "Close reverse dialog")}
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
              {reverseError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={reasonId}>{t("sales-invoicing.reason-optional", "Reason, optional")}</label>
            <Input
              id={reasonId}
              value={reverseReason}
              autoComplete="off"
              maxLength={500}
              disabled={reverseBusy}
              placeholder={t("sales-invoicing.e-g-bank-error", "e.g. Bank error")}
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
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={reverseBusy}
            onClick={() => void handleReverseConfirm()}
          >
            {reverseBusy ? t("sales-invoicing.action-reversing", "Reversing…") : t("sales-invoicing.reverse-receipt", "Reverse receipt")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
