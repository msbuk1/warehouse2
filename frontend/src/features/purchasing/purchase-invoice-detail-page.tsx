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
  if (charge.source_receipt_charge_id) return "From goods receipt";
  if (charge.source_purchase_order_charge_id || charge.source_charge_id) {
    return "From purchase order";
  }
  return charge.source_fulfilment_type
    ? `From ${plainCase(charge.source_fulfilment_type.replaceAll("_", " "), false)}`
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
      showToast("Purchase invoice voided.");
    } catch (error) {
      setVoidError(
        apiErrorMessage(error, "The purchase invoice could not be voided."),
      );
    } finally {
      setVoidBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Purchase invoice"
          subtitle="Loading purchase invoice"
          breadcrumbs={[
            { label: "Purchasing" },
            { label: "Purchase invoices", to: "/purchasing/purchase-invoices" },
            { label: "Document" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading purchase invoice</strong>
          Reading the invoice.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !invoice) {
    return (
      <>
        <PageHeader
          title="Purchase invoice"
          subtitle="The purchase invoice could not be loaded"
          breadcrumbs={[
            { label: "Purchasing" },
            { label: "Purchase invoices", to: "/purchasing/purchase-invoices" },
            { label: "Document" },
          ]}
        />
        <Panel aria-labelledby="invoice-load-error-title">
          <PanelHead title="Purchase invoice" id="invoice-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                "The purchase invoice could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>Retry</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/purchase-invoices">
                Back to purchase invoices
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
      header: "SKU",
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "description",
      header: "Description",
      render: (row) => (
        <>
          {row.product_description}
          <span className="cell-sub">
            {row.product_type_code}
            {row.is_stock_line ? "" : " · No stock line"}
          </span>
        </>
      ),
    },
    {
      key: "quantity",
      header: "Invoiced qty",
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "invoicedCost",
      header: "Invoiced cost",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: "Expected cost",
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "priceVariance",
      header: "Price variance",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "vatRate",
      header: "VAT rate",
      numeric: true,
      render: (row) => `${formatQuantity(row.vat_rate_pct)}%`,
    },
    {
      key: "net",
      header: "Net",
      numeric: true,
      render: (row) => formatMoneyGBP(row.net_amount),
    },
    {
      key: "vat",
      header: "VAT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: "Gross",
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "match",
      header: "Match",
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
        </StatusPill>
      ),
    },
    {
      key: "expenseAccount",
      header: "Expense account",
      render: (row) =>
        row.is_stock_line
          ? "— GRNI"
          : accountLabel(row.purchase_expense_account_id, accountById),
    },
  ];

  const chargeColumns: DataTableColumn<PurchaseInvoiceChargeOut>[] = [
    {
      key: "definition",
      header: "Charge",
      render: (row) =>
        `${row.definition_code}${row.definition_name ? ` · ${row.definition_name}` : ""}`,
    },
    {
      key: "source",
      header: "Source",
      render: (row) => chargeSourceLabel(row),
    },
    {
      key: "basis",
      header: "Basis",
      render: (row) => `${row.basis} · ${row.applies_per}`,
    },
    {
      key: "amount",
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "override",
      header: "Override",
      render: (row) =>
        row.is_overridden ? (
          <>
            Overridden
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
      header: "Effective",
      numeric: true,
      render: (row) => formatMoneyGBP(row.effective_amount),
    },
    {
      key: "vat",
      header: "VAT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: "Gross",
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "account",
      header: "Account",
      render: (row) => accountLabel(row.resolved_account_id, accountById),
    },
  ];

  const matchLineColumns: DataTableColumn<PurchaseInvoiceMatchLineOut>[] = [
    {
      key: "line",
      header: "Line",
      numeric: true,
      render: (row) => String(row.line_number),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "quantity",
      header: "Qty",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "invoicedCost",
      header: "Invoiced cost",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: "Expected cost",
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "variance",
      header: "Variance",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "result",
      header: "Result",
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
      header: "Payment #",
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
      header: "Source",
      render: (row) =>
        row.allocation.source_type === "PARTY_CREDIT"
          ? "Supplier credit"
          : "Cash",
    },
    {
      key: "amount",
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocation.amount),
    },
    {
      key: "status",
      header: "Allocation",
      render: (row) => (
        <StatusPill tone={row.allocation.status === "ACTIVE" ? "default" : "danger"}>
          {row.allocation.status}
        </StatusPill>
      ),
    },
    {
      key: "paymentStatus",
      header: "Payment status",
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
          "Purchase invoice",
          invoiceStatusLabel(invoice.status),
          invoice.purchase_order_number ?? "—",
          invoice.invoice_reference,
        ].join(" · ")}
        breadcrumbs={[
          { label: "Purchasing" },
          { label: "Purchase invoices", to: "/purchasing/purchase-invoices" },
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
              Back
            </Link>
            {!isVoid && canReturnGoods ? (
              <Link
                className="btn"
                to="/purchasing/purchase-returns/new"
                search={{ purchaseInvoiceId: invoice.id }}
              >
                Return goods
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
                Void
              </Button>
            ) : null}
          </>
        }
      />
      {isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-void-notice">
          This purchase invoice has been voided
          {invoice.voided_by ? ` by ${invoice.voided_by}` : ""}
          {invoice.voided_at ? ` on ${formatTimestamp(invoice.voided_at)}.` : "."}
          {" "}The original numbers below remain visible. The supplier reference
          is free to reissue.
          {invoice.void_reason ? ` Reason: ${invoice.void_reason}` : ""}
        </div>
      ) : null}
      {invoice.is_late ? (
        <div className="error-state" role="alert" data-testid="invoice-late-notice">
          Late invoice — document date {invoice.document_date} is preserved;
          posted in accounting period {invoice.accounting_date}.
        </div>
      ) : null}
      {overallMatch === "PRICE_VARIANCE" && !isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-variance-notice">
          Price variance flagged by the three-way match — posting was not
          blocked. The difference posted to purchase price variance.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-match-title">
            <PanelHead
              title="Three-way match"
              id="invoice-match-title"
              meta={matchQuery.isPending ? "Loading" : matchResultLabel(overallMatch)}
            />
            <PanelBody>
              <p className="doc-summary-note" data-testid="invoice-match-overall">
                Overall result:{" "}
                <StatusPill
                  tone={matchResultTone(overallMatch)}
                  done={overallMatch === "MATCHED"}
                >
                  {matchResultLabel(overallMatch)}
                </StatusPill>{" "}
                {overallMatch === "PRICE_VARIANCE"
                  ? "— flagged, not blocking. Variances post to PPV."
                  : overallMatch === "MATCHED"
                    ? "— invoiced costs agree with the receipt costs within tolerance."
                    : ""}
              </p>
              {matchQuery.isError ? (
                <p className="doc-summary-note">
                  Match detail unavailable — per-line results below come from
                  the invoice lines.
                </p>
              ) : null}
              <p className="doc-summary-note">
                {varianceLines.length > 0
                  ? `${varianceLines.length} line(s) with variance`
                  : "No line variances"}
              </p>
            </PanelBody>
            {matchLines.length > 0 ? (
              <DataTable
                columns={matchLineColumns}
                rows={matchLines}
                getRowKey={(row) => row.id}
                caption="Per-line three-way match results with invoiced and expected costs."
                emptyTitle="No match lines"
                emptyMessage="This invoice has no match lines."
              />
            ) : null}
          </Panel>

          <Panel aria-labelledby="invoice-detail-lines-title">
            <PanelHead
              title="Invoice lines"
              id="invoice-detail-lines-title"
              meta={`${String(invoice.lines.length).padStart(2, "0")} lines`}
            />
            <DataTable
              columns={lineColumns}
              rows={invoice.lines}
              getRowKey={(row) => row.id}
              caption="Invoiced lines with quantities, invoiced and expected costs, VAT, match results and expense accounts."
              emptyTitle="No invoice lines"
              emptyMessage="This invoice has no lines."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {invoice.lines.some((line) => !line.is_stock_line)
                    ? "Non-stock lines post to the purchase expense account shown; stock lines clear GRNI."
                    : "Stock lines clear GRNI at receipt cost; the cost difference posts to PPV."}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>Lines net</dt>
                    <dd>{formatMoneyGBP(invoice.line_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Lines VAT</dt>
                    <dd>{formatMoneyGBP(invoice.line_vat_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Charges net</dt>
                    <dd>{formatMoneyGBP(invoice.charge_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Charges VAT</dt>
                    <dd>{formatMoneyGBP(invoice.charge_vat_total)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>Total</dt>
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
              title="Charges"
              id="invoice-detail-charges-title"
              meta={
                invoice.charges.length > 0
                  ? `${invoice.charges.length} copied · Posted to expense`
                  : "None copied"
              }
            />
            <DataTable
              columns={chargeColumns}
              rows={invoice.charges}
              getRowKey={(row) => row.id}
              caption="Charges copied from the purchase order or goods receipts and posted to expense, with any override."
              emptyTitle="No charges"
              emptyMessage="This invoice copied no charges."
            />
          </Panel>

          <Panel aria-labelledby="invoice-payments-title">
            <PanelHead
              title="Payments allocated"
              id="invoice-payments-title"
              meta={
                canViewPayments
                  ? supplierPaymentsQuery.isPending
                    ? "Loading"
                    : `${invoicePaymentRows.length} allocations`
                  : "P2P"
              }
            />
            {canViewPayments ? (
              <>
                <PanelBody>
                  <p className="doc-summary-note" data-testid="invoice-open-balance">
                    Open balance{" "}
                    <strong>
                      {formatMoneyGBP(
                        openBalance(invoice.grand_total, invoiceAllocatedTotal),
                      )}
                    </strong>{" "}
                    of {formatMoneyGBP(invoice.grand_total)} · Allocated{" "}
                    {formatMoneyGBP(invoiceAllocatedTotal)}
                    {invoice.status === "PAID"
                      ? " · Settled in full"
                      : invoice.status === "PARTIALLY_PAID"
                        ? " · Partly paid"
                        : ""}
                  </p>
                </PanelBody>
                <DataTable
                  columns={paymentColumns}
                  rows={invoicePaymentRows}
                  getRowKey={(row) => row.allocation.id}
                  caption="Payments allocated to this invoice with source, amount and live or reversed state."
                  emptyTitle="No payments allocated"
                  emptyMessage="No payment or supplier credit has settled this invoice yet."
                />
              </>
            ) : (
              <PanelBody>
                <p className="doc-summary-note">
                  Payment allocations need purchasing:payment:view. Open
                  balance {formatMoneyGBP(invoice.grand_total)} before any
                  allocation.
                </p>
              </PanelBody>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Purchase invoice rail">
          <Panel aria-labelledby="invoice-detail-meta-title">
            <PanelHead title="Invoice" id="invoice-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Purchase order</dt>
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
                  <dt>Supplier</dt>
                  <dd>
                    {supplier ? `${supplier.code} · ${supplier.name}` : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>Warehouse</dt>
                  <dd>
                    {warehouse
                      ? `${warehouse.code}${warehouse.name ? ` · ${warehouse.name}` : ""}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>Supplier reference</dt>
                  <dd>{invoice.invoice_reference}</dd>
                </div>
                <div className="kv">
                  <dt>Document date</dt>
                  <dd>{invoice.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>Accounting date</dt>
                  <dd>
                    {invoice.accounting_date}
                    {invoice.is_late ? (
                      <span className="cell-sub"> Late</span>
                    ) : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>Late</dt>
                  <dd>{invoice.is_late ? "Late" : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>Currency</dt>
                  <dd>{invoice.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>Status</dt>
                  <dd>{invoiceStatusLabel(invoice.status)}</dd>
                </div>
                <div className="kv">
                  <dt>Match</dt>
                  <dd>{matchResultLabel(overallMatch)}</dd>
                </div>
                <div className="kv">
                  <dt>Journal</dt>
                  <dd>
                    {invoice.journal_entry_id
                      ? (journal?.journal_number ?? "Posted")
                      : "—"}
                  </dd>
                </div>
                {invoice.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>Reversal journal</dt>
                    <dd>Posted</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="invoice-detail-audit-title">
            <PanelHead title="Audit trail" id="invoice-detail-audit-title" meta="Events" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Created</dt>
                  <dd>
                    {formatTimestamp(invoice.created_at)} · {invoice.created_by}
                  </dd>
                </div>
                {isVoid ? (
                  <div className="kv">
                    <dt>Voided</dt>
                    <dd>
                      {formatTimestamp(invoice.voided_at)} ·{" "}
                      {invoice.voided_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Updated</dt>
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
            <span className="dialog-eyebrow">Confirm</span>
            <h2 id={voidTitleId} className="dialog-title">
              Void purchase invoice
            </h2>
            <p className="dialog-sub">
              {invoice.document_number} · {invoice.invoice_reference}
            </p>
            <p className="dialog-sub">
              The journal posted with this invoice will be reversed and the
              purchase order invoiced quantities restored. The original
              numbers stay visible. This cannot be undone here.
            </p>
          </div>
          <IconButton
            label="Close void dialog"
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
            <label htmlFor={voidReasonId}>Reason (optional)</label>
            <Input
              id={voidReasonId}
              value={voidReason}
              autoComplete="off"
              maxLength={500}
              disabled={voidBusy}
              placeholder="e.g. Wrong supplier reference"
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
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={voidBusy}
            onClick={() => void handleVoidConfirm()}
          >
            {voidBusy ? "Voiding…" : "Void invoice"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
