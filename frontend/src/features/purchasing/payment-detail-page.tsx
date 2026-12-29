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
import { t } from "@/lib/labels";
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
      showToast(t("purchasing.supplier-payment-reversed", "Supplier payment reversed."));
    } catch (error) {
      setReverseError(
        apiErrorMessage(error, t(
          "purchasing.the-supplier-payment-could-not-be-reversed",
          "The supplier payment could not be reversed.",
        )),
      );
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("purchasing.supplier-payment", "Supplier payment")}
          subtitle={t("purchasing.loading-supplier-payment", "Loading supplier payment")}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("purchasing.supplier-payments", "Supplier payments"), to: "/purchasing/supplier-payments" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("purchasing.loading-supplier-payment", "Loading supplier payment")}</strong>
          {t("purchasing.reading-the-payment", "Reading the payment.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !payment) {
    return (
      <>
        <PageHeader
          title={t("purchasing.supplier-payment", "Supplier payment")}
          subtitle={t(
            "purchasing.the-supplier-payment-could-not-be-loaded",
            "The supplier payment could not be loaded",
          )}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("purchasing.supplier-payments", "Supplier payments"), to: "/purchasing/supplier-payments" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="payment-load-error-title">
          <PanelHead title={t("purchasing.supplier-payment", "Supplier payment")} id="payment-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                t(
                  "purchasing.the-supplier-payment-could-not-be-loaded-2",
                  "The supplier payment could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/supplier-payments">
                {t("purchasing.back-to-supplier-payments", "Back to supplier payments")}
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
      header: t("common.invoice", "Invoice #"),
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
      header: t("purchasing.supplier-ref", "Supplier ref"),
      render: (row) =>
        row.purchase_invoice_id
          ? (invoiceById.get(row.purchase_invoice_id)?.invoice_reference ?? "—")
          : "—",
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) =>
        row.source_type === "PARTY_CREDIT" ? t("purchasing.supplier-credit", "Supplier credit") : t("common.cash", "Cash"),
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
          t("purchasing.supplier-payment", "Supplier payment"),
          paymentStatusLabel(payment.status),
          supplier ? `${supplier.code} · ${supplier.name}` : "—",
          method ? `${method.code} · ${method.name}` : "—",
        ].join(" · ")}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("purchasing.supplier-payments", "Supplier payments"), to: "/purchasing/supplier-payments" },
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
        <div className="error-state" role="alert" data-testid="payment-reversed-notice">
          {t("purchasing.this-supplier-payment-has-been-reversed-reversed-by", "This supplier payment has been reversed{reversedBy}{reversedAt} Allocated invoices are reopened and any supplier credit it created is reversed.", { reversedBy: payment.reversed_by ? ` ${t("purchasing.by-reversed-by", "by {reversedBy}", { reversedBy: payment.reversed_by })}` : "", reversedAt: payment.reversed_at ? ` ${t(
            "purchasing.on-reversed-at",
            "on {reversedAt}.",
            { reversedAt: formatTimestamp(payment.reversed_at) },
          )}` : "." })}
          {payment.reversal_reason ? ` ${t(
            "purchasing.reason-reversal-reason",
            "Reason: {reversalReason}",
            { reversalReason: payment.reversal_reason },
          )}` : ""}
        </div>
      ) : null}
      {payment.is_late ? (
        <div className="error-state" role="alert" data-testid="payment-late-notice">
          {t(
            "purchasing.late-payment-bank-date-document-date-is-preserved",
            "Late payment — bank date {documentDate} is preserved; posted in accounting period {accountingDate}.",
            { documentDate: payment.document_date, accountingDate: payment.accounting_date },
          )}
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-detail-allocations-title">
            <PanelHead
              title={t("common.allocations", "Allocations")}
              id="payment-detail-allocations-title"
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
                "purchasing.allocations-of-this-payment-to-supplier-invoices",
                "Allocations of this payment to supplier invoices, with cash or held-credit sourcing and live or reversed state.",
              )}
              emptyTitle={t("common.no-allocations", "No allocations")}
              emptyMessage={t(
                "purchasing.this-payment-settled-no-invoice-directly",
                "This payment settled no invoice directly.",
              )}
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {payment.allocations.length === 0
                    ? t(
                      "purchasing.no-invoice-was-settled-by-this-payment",
                      "No invoice was settled by this payment.",
                    )
                    : t(
                      "purchasing.cash-lines-draw-on-this-payment-credit",
                      "Cash lines draw on this payment; credit lines draw on held supplier credit.",
                    )}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("purchasing.cash-allocated", "Cash allocated")}</dt>
                    <dd>{formatMoneyGBP(payment.allocated_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("purchasing.unallocated-to-credit", "Unallocated to credit")}</dt>
                    <dd data-testid="payment-unallocated-credit">
                      {formatMoneyGBP(payment.unallocated_amount)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("purchasing.payment-2", "Payment")}</dt>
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
              <PanelHead title={t("purchasing.supplier-credit-created", "Supplier credit created")} id="payment-detail-credit-title" meta={t("purchasing.held", "Held")} />
              <PanelBody>
                <p className="doc-summary-note" data-testid="payment-credit-created">
                  {t(
                    "purchasing.the-unallocated-remainder-of-unallocated-amount-is-held",
                    "The unallocated remainder of {unallocatedAmount} is held as supplier credit on this account.",
                    { unallocatedAmount: formatMoneyGBP(payment.unallocated_amount) },
                  )}{" "}
                  <Link className="row-link" to="/purchasing/supplier-credits">
                    {t("purchasing.view-supplier-cash-allocation", "View supplier cash allocation")}
                  </Link>
                </p>
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("purchasing.supplier-payment-rail", "Supplier payment rail")}>
          <Panel aria-labelledby="payment-detail-meta-title">
            <PanelHead title={t("purchasing.payment-2", "Payment")} id="payment-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.supplier", "Supplier")}</dt>
                  <dd>{supplier ? `${supplier.code} · ${supplier.name}` : "—"}</dd>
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
                  <dt>{t("purchasing.bank-document-date", "Bank / document date")}</dt>
                  <dd>{payment.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.accounting-date", "Accounting date")}</dt>
                  <dd>
                    {payment.accounting_date}
                    {payment.is_late ? <span className="cell-sub"> {t("purchasing.late", "Late")}</span> : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.late", "Late")}</dt>
                  <dd>{payment.is_late ? t("purchasing.late", "Late") : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.prepayment", "Prepayment")}</dt>
                  <dd>{payment.is_prepayment ? t("purchasing.prepayment", "Prepayment") : "—"}</dd>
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
                  <dt>{t("purchasing.ap-account", "AP account")}</dt>
                  <dd>{accountLabel(payment.ap_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.bank-account", "Bank account")}</dt>
                  <dd data-testid="payment-bank-account-name">
                    {payment.bank_account_id
                      ? (bankAccountById.get(payment.bank_account_id)?.name ??
                        accountLabel(payment.bank_gl_account_id, accountById))
                      : accountLabel(payment.bank_gl_account_id, accountById)}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.bank-gl-account", "Bank GL account")}</dt>
                  <dd>{accountLabel(payment.bank_gl_account_id, accountById)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.journal", "Journal")}</dt>
                  <dd>
                    {payment.journal_entry_id
                      ? (journal?.journal_number ?? t("common.posted", "Posted"))
                      : "—"}
                  </dd>
                </div>
                {payment.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>{t("purchasing.reversal-journal", "Reversal journal")}</dt>
                    <dd>{reversalJournal?.journal_number ?? t("common.posted", "Posted")}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="payment-detail-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="payment-detail-audit-title" meta={t("common.events", "Events")} />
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
                      {formatTimestamp(payment.reversed_at)} ·{" "}
                      {payment.reversed_by ?? "—"}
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
              {t("purchasing.reverse-supplier-payment", "Reverse supplier payment")}
            </h2>
            <p className="dialog-sub">
              {payment.document_number} · {formatMoneyGBP(payment.amount)}
            </p>
            <p className="dialog-sub">
              {t(
                "purchasing.the-journal-will-be-reversed-allocations-removed",
                "The journal will be reversed, allocations removed and invoices reopened, and any supplier credit this payment created will be reversed. This cannot be undone here.",
              )}
            </p>
          </div>
          <IconButton
            label={t("purchasing.close-reverse-dialog", "Close reverse dialog")}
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
            <label htmlFor={reasonId}>{t("purchasing.reason-optional", "Reason (optional)")}</label>
            <Input
              id={reasonId}
              value={reverseReason}
              autoComplete="off"
              maxLength={500}
              disabled={reverseBusy}
              placeholder={t("purchasing.e-g-paid-double", "e.g. Paid double")}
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
            {reverseBusy ? t("purchasing.action-reversing", "Reversing…") : t("purchasing.reverse-payment", "Reverse payment")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
