import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { allAccountsQueryOptions, journalQueryOptions } from "@/features/ledger/queries";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type {
  PurchaseInvoiceChargeOut,
  PurchaseInvoiceLineOut,
  PurchaseInvoiceMatchLineOut,
} from "./invoice-api";
import {
  invoiceStatusLabel,
  invoiceStatusTone,
  matchResultLabel,
  matchResultTone,
} from "./invoice-constants";
import {
  purchaseInvoiceMatchQueryOptions,
  purchaseInvoiceQueryOptions,
  voidPurchaseInvoiceAndInvalidate,
} from "./invoice-queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  allocatedByInvoice,
  openBalance,
} from "./payment-constants";
import type { PaymentAllocationOut, PaymentOut } from "./payment-api";
import {
  paymentQueryOptions,
  paymentsQueryOptions,
} from "./payment-queries";
import { t, tx } from "@/lib/labels";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface PurchaseInvoiceDetailPageProps {
  purchaseInvoiceId: string;
  canVoid: boolean;
  /** `purchasing:payment:view` — gates the payments-allocated section fetch. */
  canViewPayments?: boolean;
  /** `purchasing:return:create` — gates the RETURN GOODS action. */
  canReturnGoods?: boolean;
}

interface InvoicePaymentRow {
  allocation: PaymentAllocationOut;
  payment: PaymentOut;
}

function accountLabel(
  accountId: string | null,
  byId: Map<string, { code: string; name: string }>,
): string {
  if (!accountId) return "—";
  const account = byId.get(accountId);
  return account ? `${account.code} · ${account.name}` : "—";
}

function chargeSourceLabel(charge: PurchaseInvoiceChargeOut): string {
  if (charge.source_receipt_charge_id) return t("purchasing.from-goods-receipt", "From goods receipt");
  if (charge.source_purchase_order_charge_id || charge.source_charge_id) {
    return t("purchasing.from-purchase-order", "From purchase order");
  }
  return charge.source_fulfilment_type
    ? t(
      "purchasing.from-plain-case",
      "From {plainCase}",
      { plainCase: plainCase(charge.source_fulfilment_type.replaceAll("_", " "), false) },
    )
    : "—";
}

/**
 * Recorded purchase invoice (feature 11): header, lines with expected vs
 * invoiced costs and per-line match results, copied charges with sources,
 * totals, the three-way match panel and journal links. Corrections use
 * VOID — the backend accepts an optional reason, audited on the invoice.
 */
export function PurchaseInvoiceDetailPage({
  purchaseInvoiceId,
  canVoid,
  canViewPayments = false,
  canReturnGoods = false,
}: PurchaseInvoiceDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const voidTitleId = useId();
  const voidReasonId = useId();

  const detailQuery = useQuery(purchaseInvoiceQueryOptions(purchaseInvoiceId));
  const invoice = detailQuery.data?.data ?? null;
  const matchQuery = useQuery(purchaseInvoiceMatchQueryOptions(purchaseInvoiceId));

  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () => new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const accountsQuery = useQuery({ ...allAccountsQueryOptions({}), retry: false });
  const accountById = useMemo(
    () => new Map((accountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [accountsQuery.data?.data],
  );

  const journalQuery = useQuery({
    ...journalQueryOptions(invoice?.journal_entry_id ?? ""),
    retry: false,
  });
  const journal = journalQuery.data ?? null;

  // Feature 12 additive section: payments allocated to this invoice.
  // The invoice payload carries no allocation fields, so allocations are
  // summed/listed from this supplier's payment details (fetch gated on
  // purchasing:payment:view). Existing screens are otherwise unchanged.
  const supplierPaymentsQuery = useQuery({
    ...paymentsQueryOptions({
      supplierId: invoice?.supplier_id || undefined,
      pageSize: 100,
    }),
    enabled: canViewPayments && Boolean(invoice?.supplier_id),
    retry: false,
  });
  const supplierPaymentIds = useMemo(
    () =>
      (supplierPaymentsQuery.data?.data ?? []).map((row) => row.id),
    [supplierPaymentsQuery.data?.data],
  );
  const supplierPaymentDetailQueries = useQueries({
    queries: canViewPayments
      ? supplierPaymentIds.map((id) => paymentQueryOptions(id))
      : [],
  });
  const invoicePaymentRows = useMemo<InvoicePaymentRow[]>(() => {
    const rows: InvoicePaymentRow[] = [];
    for (const query of supplierPaymentDetailQueries) {
      const payment = query.data?.data;
      if (!payment) continue;
      for (const allocation of payment.allocations) {
        if (allocation.purchase_invoice_id === purchaseInvoiceId) {
          rows.push({ allocation, payment });
        }
      }
    }
    return rows;
  }, [purchaseInvoiceId, supplierPaymentDetailQueries]);
  const invoiceAllocatedTotal = useMemo(
    () =>
      allocatedByInvoice(
        supplierPaymentDetailQueries
          .map((query) => query.data?.data)
          .filter((row): row is NonNullable<typeof row> => Boolean(row)),
      ).get(purchaseInvoiceId) ?? "0",
    [purchaseInvoiceId, supplierPaymentDetailQueries],
  );

  const handleVoidConfirm = async () => {
    setVoidBusy(true);
    setVoidError(null);
    try {
      const reason = voidReason.trim();
      await voidPurchaseInvoiceAndInvalidate(queryClient, purchaseInvoiceId, {
        ...(reason ? { reason } : {}),
      });
      setVoidOpen(false);
      setVoidReason("");
      showToast(t("purchasing.purchase-invoice-voided", "Purchase invoice voided."));
    } catch (error) {
      setVoidError(
        apiErrorMessage(error, t(
          "purchasing.the-purchase-invoice-could-not-be-voided",
          "The purchase invoice could not be voided.",
        )),
      );
    } finally {
      setVoidBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("purchasing.purchase-invoice", "Purchase invoice")}
          subtitle={t("purchasing.loading-purchase-invoice", "Loading purchase invoice")}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.purchase-invoices", "Purchase invoices"), to: "/purchasing/purchase-invoices" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("purchasing.loading-purchase-invoice", "Loading purchase invoice")}</strong>
          {t("purchasing.reading-the-invoice", "Reading the invoice.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !invoice) {
    return (
      <>
        <PageHeader
          title={t("purchasing.purchase-invoice", "Purchase invoice")}
          subtitle={t(
            "purchasing.the-purchase-invoice-could-not-be-loaded",
            "The purchase invoice could not be loaded",
          )}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.purchase-invoices", "Purchase invoices"), to: "/purchasing/purchase-invoices" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="invoice-load-error-title">
          <PanelHead title={t("purchasing.purchase-invoice", "Purchase invoice")} id="invoice-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                t(
                  "purchasing.the-purchase-invoice-could-not-be-loaded-2",
                  "The purchase invoice could not be loaded.",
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
              <Link className="btn" to="/purchasing/purchase-invoices">
                {t("purchasing.back-to-purchase-invoices", "Back to purchase invoices")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const supplier = supplierById.get(invoice.supplier_id);
  const warehouse = invoice.warehouse_id
    ? warehouseById.get(invoice.warehouse_id)
    : undefined;
  const isVoid = invoice.status === "VOID";
  const overallMatch = matchQuery.data?.match_result ?? invoice.match_result;
  const matchLines = matchQuery.data?.lines ?? [];
  const varianceLines = matchLines.filter((line) => line.match_result !== "MATCHED");

  const lineColumns: DataTableColumn<PurchaseInvoiceLineOut>[] = [
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => (
        <>
          {row.product_description}
          <span className="cell-sub">
            {row.product_type_code}
            {row.is_stock_line ? "" : ` · ${t("purchasing.no-stock-line", "No stock line")}`}
          </span>
        </>
      ),
    },
    {
      key: "quantity",
      header: t("purchasing.invoiced-qty", "Invoiced qty"),
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "invoicedCost",
      header: t("purchasing.invoiced-cost", "Invoiced cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: t("purchasing.expected-cost", "Expected cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "priceVariance",
      header: t("purchasing.price-variance", "Price variance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "vatRate",
      header: t("purchasing.vat-rate", "VAT rate"),
      numeric: true,
      render: (row) => `${formatQuantity(row.vat_rate_pct)}%`,
    },
    {
      key: "net",
      header: t("purchasing.net", "Net"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_amount),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: t("purchasing.gross", "Gross"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "match",
      header: t("purchasing.match", "Match"),
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
        </StatusPill>
      ),
    },
    {
      key: "expenseAccount",
      header: t("purchasing.expense-account", "Expense account"),
      render: (row) =>
        row.is_stock_line
          ? t("purchasing.grni", "— GRNI")
          : accountLabel(row.purchase_expense_account_id, accountById),
    },
  ];

  const chargeColumns: DataTableColumn<PurchaseInvoiceChargeOut>[] = [
    {
      key: "definition",
      header: t("common.charge", "Charge"),
      render: (row) =>
        `${row.definition_code}${row.definition_name ? ` · ${row.definition_name}` : ""}`,
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => chargeSourceLabel(row),
    },
    {
      key: "basis",
      header: t("common.basis", "Basis"),
      render: (row) => `${row.basis} · ${row.applies_per}`,
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "override",
      header: t("purchasing.override", "Override"),
      render: (row) =>
        row.is_overridden ? (
          <>
            {t("purchasing.overridden", "Overridden")}
            {row.override_reason ? (
              <span className="cell-sub">{row.override_reason}</span>
            ) : null}
          </>
        ) : (
          "—"
        ),
    },
    {
      key: "effective",
      header: t("purchasing.effective", "Effective"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.effective_amount),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: t("purchasing.gross", "Gross"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "account",
      header: t("common.account", "Account"),
      render: (row) => accountLabel(row.resolved_account_id, accountById),
    },
  ];

  const matchLineColumns: DataTableColumn<PurchaseInvoiceMatchLineOut>[] = [
    {
      key: "line",
      header: t("common.line", "Line"),
      numeric: true,
      render: (row) => String(row.line_number),
    },
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "quantity",
      header: t("common.qty", "Qty"),
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "invoicedCost",
      header: t("purchasing.invoiced-cost", "Invoiced cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: t("purchasing.expected-cost", "Expected cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "variance",
      header: t("common.variance", "Variance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "result",
      header: t("purchasing.result", "Result"),
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
        </StatusPill>
      ),
    },
  ];

  const paymentColumns: DataTableColumn<InvoicePaymentRow>[] = [
    {
      key: "payment",
      header: t("purchasing.payment", "Payment #"),
      render: (row) => (
        <Link
          className="row-link"
          to="/purchasing/supplier-payments/$paymentId"
          params={{ paymentId: row.payment.id }}
        >
          {row.payment.document_number}
        </Link>
      ),
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) =>
        row.allocation.source_type === "PARTY_CREDIT"
          ? t("purchasing.supplier-credit", "Supplier credit")
          : t("common.cash", "Cash"),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocation.amount),
    },
    {
      key: "status",
      header: t("purchasing.allocation", "Allocation"),
      render: (row) => (
        <StatusPill tone={row.allocation.status === "ACTIVE" ? "default" : "danger"}>
          {row.allocation.status}
        </StatusPill>
      ),
    },
    {
      key: "paymentStatus",
      header: t("purchasing.payment-status", "Payment status"),
      render: (row) => (
        <StatusPill
          tone={row.payment.status === "POSTED" ? "default" : "danger"}
        >
          {sentenceCase(row.payment.status)}
        </StatusPill>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={invoice.document_number}
        subtitle={[
          t("purchasing.purchase-invoice", "Purchase invoice"),
          invoiceStatusLabel(invoice.status),
          invoice.purchase_order_number ?? "—",
          invoice.invoice_reference,
        ].join(" · ")}
        breadcrumbs={[
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.purchase-invoices", "Purchase invoices"), to: "/purchasing/purchase-invoices" },
          { label: invoice.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={invoiceStatusTone(invoice.status)} done={invoice.status === "PAID"}>
                {invoiceStatusLabel(invoice.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/purchasing/purchase-invoices">
              {t("common.back", "Back")}
            </Link>
            {!isVoid && canReturnGoods ? (
              <Link
                className="btn"
                to="/purchasing/purchase-returns/new"
                search={{ purchaseInvoiceId: invoice.id }}
              >
                {t("purchasing.return-goods", "Return goods")}
              </Link>
            ) : null}
            {!isVoid && canVoid && invoice.status === "RECORDED" ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setVoidError(null);
                  setVoidOpen(true);
                }}
              >
                {t("purchasing.action-void", "Void")}
              </Button>
            ) : null}
          </>
        }
      />
      {isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-void-notice">
          {t(
            "purchasing.this-purchase-invoice-has-been-voided-voided-by",
            "This purchase invoice has been voided{voidedBy}{voidedAt} The original numbers below remain visible. The supplier reference is free to reissue.",
            { voidedBy: invoice.voided_by ? ` ${t("purchasing.by-voided-by", "by {voidedBy}", { voidedBy: invoice.voided_by })}` : "", voidedAt: invoice.voided_at ? ` ${t("purchasing.on-voided-at", "on {voidedAt}.", { voidedAt: formatTimestamp(invoice.voided_at) })}` : "." },
          )}
          {invoice.void_reason ? ` ${t("purchasing.reason-void-reason", "Reason: {voidReason}", { voidReason: invoice.void_reason })}` : ""}
        </div>
      ) : null}
      {invoice.is_late ? (
        <div className="error-state" role="alert" data-testid="invoice-late-notice">
          {t(
            "purchasing.late-invoice-document-date-document-date-is-preserved",
            "Late invoice — document date {documentDate} is preserved; posted in accounting period {accountingDate}.",
            { documentDate: invoice.document_date, accountingDate: invoice.accounting_date },
          )}
        </div>
      ) : null}
      {overallMatch === "PRICE_VARIANCE" && !isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-variance-notice">
          {t(
            "purchasing.price-variance-flagged-by-the-three-way",
            "Price variance flagged by the three-way match — posting was not blocked. The difference posted to purchase price variance.",
          )}
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-match-title">
            <PanelHead
              title={t("purchasing.three-way-match", "Three-way match")}
              id="invoice-match-title"
              meta={matchQuery.isPending ? t("common.loading", "Loading") : matchResultLabel(overallMatch)}
            />
            <PanelBody>
              <p className="doc-summary-note" data-testid="invoice-match-overall">
                {t("purchasing.overall-result", "Overall result:")}{" "}
                <StatusPill
                  tone={matchResultTone(overallMatch)}
                  done={overallMatch === "MATCHED"}
                >
                  {matchResultLabel(overallMatch)}
                </StatusPill>{" "}
                {overallMatch === "PRICE_VARIANCE"
                  ? t(
                    "purchasing.flagged-not-blocking-variances-post-to-ppv",
                    "— flagged, not blocking. Variances post to PPV.",
                  )
                  : overallMatch === "MATCHED"
                    ? t(
                      "purchasing.invoiced-costs-agree-with-the-receipt-costs",
                      "— invoiced costs agree with the receipt costs within tolerance.",
                    )
                    : ""}
              </p>
              {matchQuery.isError ? (
                <p className="doc-summary-note">
                  {t(
                    "purchasing.match-detail-unavailable-per-line-results-below",
                    "Match detail unavailable — per-line results below come from the invoice lines.",
                  )}
                </p>
              ) : null}
              <p className="doc-summary-note">
                {varianceLines.length > 0
                  ? t(
                    "purchasing.variance-lines-line-s-with-variance",
                    "{varianceLines} line(s) with variance",
                    { varianceLines: varianceLines.length },
                  )
                  : t("purchasing.no-line-variances", "No line variances")}
              </p>
            </PanelBody>
            {matchLines.length > 0 ? (
              <DataTable
                columns={matchLineColumns}
                rows={matchLines}
                getRowKey={(row) => row.id}
                caption={t(
                  "purchasing.per-line-three-way-match-results-with",
                  "Per-line three-way match results with invoiced and expected costs.",
                )}
                emptyTitle={t("purchasing.no-match-lines", "No match lines")}
                emptyMessage={t("purchasing.this-invoice-has-no-match-lines", "This invoice has no match lines.")}
              />
            ) : null}
          </Panel>

          <Panel aria-labelledby="invoice-detail-lines-title">
            <PanelHead
              title={t("purchasing.invoice-lines", "Invoice lines")}
              id="invoice-detail-lines-title"
              meta={t(
                "common.count-lines",
                "{count} lines",
                { count: String(invoice.lines.length).padStart(2, "0") },
              )}
            />
            <DataTable
              columns={lineColumns}
              rows={invoice.lines}
              getRowKey={(row) => row.id}
              caption={t(
                "purchasing.invoiced-lines-with-quantities-invoiced-and-expected",
                "Invoiced lines with quantities, invoiced and expected costs, VAT, match results and expense accounts.",
              )}
              emptyTitle={t("purchasing.no-invoice-lines", "No invoice lines")}
              emptyMessage={t("purchasing.this-invoice-has-no-lines", "This invoice has no lines.")}
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {invoice.lines.some((line) => !line.is_stock_line)
                    ? t(
                      "purchasing.non-stock-lines-post-to-the-purchase",
                      "Non-stock lines post to the purchase expense account shown; stock lines clear GRNI.",
                    )
                    : t(
                      "purchasing.stock-lines-clear-grni-at-receipt-cost",
                      "Stock lines clear GRNI at receipt cost; the cost difference posts to PPV.",
                    )}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("purchasing.lines-net", "Lines net")}</dt>
                    <dd>{formatMoneyGBP(invoice.line_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("purchasing.lines-vat", "Lines VAT")}</dt>
                    <dd>{formatMoneyGBP(invoice.line_vat_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.charges-net", "Charges net")}</dt>
                    <dd>{formatMoneyGBP(invoice.charge_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("purchasing.charges-vat", "Charges VAT")}</dt>
                    <dd>{formatMoneyGBP(invoice.charge_vat_total)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("common.total", "Total")}</dt>
                    <dd data-testid="invoice-grand-total">
                      {formatMoneyGBP(invoice.grand_total)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="invoice-detail-charges-title">
            <PanelHead
              title={t("common.charges", "Charges")}
              id="invoice-detail-charges-title"
              meta={
                invoice.charges.length > 0
                  ? t(
                    "purchasing.charges-copied-posted-to-expense",
                    "{charges} copied · Posted to expense",
                    { charges: invoice.charges.length },
                  )
                  : t("purchasing.none-copied", "None copied")
              }
            />
            <DataTable
              columns={chargeColumns}
              rows={invoice.charges}
              getRowKey={(row) => row.id}
              caption={t(
                "purchasing.charges-copied-from-the-purchase-order-or",
                "Charges copied from the purchase order or goods receipts and posted to expense, with any override.",
              )}
              emptyTitle={t("common.no-charges", "No charges")}
              emptyMessage={t("purchasing.this-invoice-copied-no-charges", "This invoice copied no charges.")}
            />
          </Panel>

          <Panel aria-labelledby="invoice-payments-title">
            <PanelHead
              title={t("purchasing.payments-allocated", "Payments allocated")}
              id="invoice-payments-title"
              meta={
                canViewPayments
                  ? supplierPaymentsQuery.isPending
                    ? t("common.loading", "Loading")
                    : t(
                      "purchasing.invoice-payment-rows-allocations",
                      "{invoicePaymentRows} allocations",
                      { invoicePaymentRows: invoicePaymentRows.length },
                    )
                  : "P2P"
              }
            />
            {canViewPayments ? (
              <>
                <PanelBody>
                  <p className="doc-summary-note" data-testid="invoice-open-balance">
                    {tx("purchasing.open-balance-grand-total-of-grand-total2-allocated-invoice-a", "Open balance {grandTotal} of {grandTotal2} · Allocated {invoiceAllocatedTotal}{value}", { grandTotal: <strong>
                      {formatMoneyGBP(
                        openBalance(invoice.grand_total, invoiceAllocatedTotal),
                      )}
                    </strong>, grandTotal2: formatMoneyGBP(invoice.grand_total), invoiceAllocatedTotal: formatMoneyGBP(invoiceAllocatedTotal), value: invoice.status === "PAID"
                      ? ` · ${t("purchasing.settled-in-full", "Settled in full")}`
                      : invoice.status === "PARTIALLY_PAID"
                        ? ` · ${t("purchasing.partly-paid", "Partly paid")}`
                        : "" })}
                  </p>
                </PanelBody>
                <DataTable
                  columns={paymentColumns}
                  rows={invoicePaymentRows}
                  getRowKey={(row) => row.allocation.id}
                  caption={t(
                    "purchasing.payments-allocated-to-this-invoice-with-source",
                    "Payments allocated to this invoice with source, amount and live or reversed state.",
                  )}
                  emptyTitle={t("purchasing.no-payments-allocated", "No payments allocated")}
                  emptyMessage={t(
                    "purchasing.no-payment-or-supplier-credit-has-settled",
                    "No payment or supplier credit has settled this invoice yet.",
                  )}
                />
              </>
            ) : (
              <PanelBody>
                <p className="doc-summary-note">
                  {t(
                    "purchasing.payment-allocations-need-purchasing-payment-view-open",
                    "Payment allocations need purchasing:payment:view. Open balance {grandTotal} before any allocation.",
                    { grandTotal: formatMoneyGBP(invoice.grand_total) },
                  )}
                </p>
              </PanelBody>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label={t("purchasing.purchase-invoice-rail", "Purchase invoice rail")}>
          <Panel aria-labelledby="invoice-detail-meta-title">
            <PanelHead title={t("common.invoice-2", "Invoice")} id="invoice-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.purchase-order", "Purchase order")}</dt>
                  <dd>
                    <Link
                      className="row-link"
                      to="/purchasing/purchase-orders/$purchaseOrderId"
                      params={{ purchaseOrderId: invoice.purchase_order_id }}
                    >
                      {invoice.purchase_order_number ?? "—"}
                    </Link>
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.supplier", "Supplier")}</dt>
                  <dd>
                    {supplier ? `${supplier.code} · ${supplier.name}` : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.warehouse", "Warehouse")}</dt>
                  <dd>
                    {warehouse
                      ? `${warehouse.code}${warehouse.name ? ` · ${warehouse.name}` : ""}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.supplier-reference", "Supplier reference")}</dt>
                  <dd>{invoice.invoice_reference}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.document-date", "Document date")}</dt>
                  <dd>{invoice.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.accounting-date", "Accounting date")}</dt>
                  <dd>
                    {invoice.accounting_date}
                    {invoice.is_late ? (
                      <span className="cell-sub"> {t("purchasing.late", "Late")}</span>
                    ) : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.late", "Late")}</dt>
                  <dd>{invoice.is_late ? t("purchasing.late", "Late") : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.currency", "Currency")}</dt>
                  <dd>{invoice.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>{invoiceStatusLabel(invoice.status)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.match", "Match")}</dt>
                  <dd>{matchResultLabel(overallMatch)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.journal", "Journal")}</dt>
                  <dd>
                    {invoice.journal_entry_id
                      ? (journal?.journal_number ?? t("common.posted", "Posted"))
                      : "—"}
                  </dd>
                </div>
                {invoice.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>{t("purchasing.reversal-journal", "Reversal journal")}</dt>
                    <dd>{t("common.posted", "Posted")}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="invoice-detail-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="invoice-detail-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(invoice.created_at)} · {invoice.created_by}
                  </dd>
                </div>
                {isVoid ? (
                  <div className="kv">
                    <dt>{t("purchasing.voided", "Voided")}</dt>
                    <dd>
                      {formatTimestamp(invoice.voided_at)} ·{" "}
                      {invoice.voided_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
                  <dd>{formatTimestamp(invoice.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <Dialog
        open={voidOpen}
        onClose={() => {
          if (!voidBusy) {
            setVoidOpen(false);
            setVoidError(null);
          }
        }}
        aria-labelledby={voidTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
            <h2 id={voidTitleId} className="dialog-title">
              {t("purchasing.void-purchase-invoice", "Void purchase invoice")}
            </h2>
            <p className="dialog-sub">
              {invoice.document_number} · {invoice.invoice_reference}
            </p>
            <p className="dialog-sub">
              {t(
                "purchasing.the-journal-posted-with-this-invoice-will",
                "The journal posted with this invoice will be reversed and the purchase order invoiced quantities restored. The original numbers stay visible. This cannot be undone here.",
              )}
            </p>
          </div>
          <IconButton
            label={t("purchasing.close-void-dialog", "Close void dialog")}
            size="sm"
            onClick={() => {
              if (!voidBusy) setVoidOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {voidError ? (
            <div className="error-state" role="alert">
              {voidError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={voidReasonId}>{t("purchasing.reason-optional", "Reason (optional)")}</label>
            <Input
              id={voidReasonId}
              value={voidReason}
              autoComplete="off"
              maxLength={500}
              disabled={voidBusy}
              placeholder={t("purchasing.e-g-wrong-supplier-reference", "e.g. Wrong supplier reference")}
              onChange={(event) => setVoidReason(event.target.value)}
            />
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setVoidOpen(false);
              setVoidError(null);
            }}
            disabled={voidBusy}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={voidBusy}
            onClick={() => void handleVoidConfirm()}
          >
            {voidBusy ? t("purchasing.action-voiding", "Voiding…") : t("purchasing.void-invoice", "Void invoice")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
