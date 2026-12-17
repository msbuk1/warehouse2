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
  if (charge.source_receipt_charge_id) return "FROM GOODS RECEIPT";
  if (charge.source_purchase_order_charge_id || charge.source_charge_id) {
    return "FROM PURCHASE ORDER";
  }
  return charge.source_fulfilment_type
    ? `FROM ${charge.source_fulfilment_type.replaceAll("_", " ")}`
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
      showToast("PURCHASE INVOICE VOIDED.");
    } catch (error) {
      setVoidError(
        apiErrorMessage(error, "THE PURCHASE INVOICE COULD NOT BE VOIDED."),
      );
    } finally {
      setVoidBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="PURCHASE INVOICE"
          subtitle="LOADING PURCHASE INVOICE"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE INVOICES", to: "/purchasing/purchase-invoices" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PURCHASE INVOICE</strong>
          READING THE INVOICE.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !invoice) {
    return (
      <>
        <PageHeader
          title="PURCHASE INVOICE"
          subtitle="THE PURCHASE INVOICE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE INVOICES", to: "/purchasing/purchase-invoices" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="invoice-load-error-title">
          <PanelHead title="PURCHASE INVOICE" id="invoice-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE PURCHASE INVOICE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/purchase-invoices">
                [ BACK TO PURCHASE INVOICES ]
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
      header: "DESCRIPTION",
      render: (row) => (
        <>
          {row.product_description}
          <span className="cell-sub">
            {row.product_type_code}
            {row.is_stock_line ? "" : " · NO STOCK LINE"}
          </span>
        </>
      ),
    },
    {
      key: "quantity",
      header: "INVOICED QTY",
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "invoicedCost",
      header: "INVOICED COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: "EXPECTED COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "priceVariance",
      header: "PRICE VARIANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "vatRate",
      header: "VAT RATE",
      numeric: true,
      render: (row) => `${formatQuantity(row.vat_rate_pct)}%`,
    },
    {
      key: "net",
      header: "NET",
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
      header: "GROSS",
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "match",
      header: "MATCH",
      render: (row) => (
        <StatusPill tone={matchResultTone(row.match_result)} done={row.match_result === "MATCHED"}>
          {matchResultLabel(row.match_result)}
        </StatusPill>
      ),
    },
    {
      key: "expenseAccount",
      header: "EXPENSE ACCOUNT",
      render: (row) =>
        row.is_stock_line
          ? "— GRNI"
          : accountLabel(row.purchase_expense_account_id, accountById),
    },
  ];

  const chargeColumns: DataTableColumn<PurchaseInvoiceChargeOut>[] = [
    {
      key: "definition",
      header: "CHARGE",
      render: (row) =>
        `${row.definition_code}${row.definition_name ? ` · ${row.definition_name}` : ""}`,
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => chargeSourceLabel(row),
    },
    {
      key: "basis",
      header: "BASIS",
      render: (row) => `${row.basis} · ${row.applies_per}`,
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "override",
      header: "OVERRIDE",
      render: (row) =>
        row.is_overridden ? (
          <>
            [ OVERRIDDEN ]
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
      header: "EFFECTIVE",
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
      header: "GROSS",
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
    {
      key: "account",
      header: "ACCOUNT",
      render: (row) => accountLabel(row.resolved_account_id, accountById),
    },
  ];

  const matchLineColumns: DataTableColumn<PurchaseInvoiceMatchLineOut>[] = [
    {
      key: "line",
      header: "LINE",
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
      header: "QTY",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "invoicedCost",
      header: "INVOICED COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "expectedCost",
      header: "EXPECTED COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "variance",
      header: "VARIANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
    {
      key: "result",
      header: "RESULT",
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
      header: "PAYMENT #",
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
      header: "SOURCE",
      render: (row) =>
        row.allocation.source_type === "PARTY_CREDIT"
          ? "SUPPLIER CREDIT"
          : "CASH",
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.allocation.amount),
    },
    {
      key: "status",
      header: "ALLOCATION",
      render: (row) => (
        <StatusPill tone={row.allocation.status === "ACTIVE" ? "default" : "danger"}>
          {row.allocation.status}
        </StatusPill>
      ),
    },
    {
      key: "paymentStatus",
      header: "PAYMENT STATUS",
      render: (row) => (
        <StatusPill
          tone={row.payment.status === "POSTED" ? "default" : "danger"}
        >
          {row.payment.status}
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
          "PURCHASE INVOICE",
          invoiceStatusLabel(invoice.status),
          invoice.purchase_order_number ?? "—",
          invoice.invoice_reference,
        ].join(" · ")}
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "PURCHASE INVOICES", to: "/purchasing/purchase-invoices" },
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
              [ BACK ]
            </Link>
            {!isVoid && canReturnGoods ? (
              <Link
                className="btn"
                to="/purchasing/purchase-returns/new"
                search={{ purchaseInvoiceId: invoice.id }}
              >
                [ RETURN GOODS ]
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
                [ VOID ]
              </Button>
            ) : null}
          </>
        }
      />
      {isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-void-notice">
          [!] THIS PURCHASE INVOICE HAS BEEN VOIDED
          {invoice.voided_by ? ` BY ${invoice.voided_by}` : ""}
          {invoice.voided_at ? ` ON ${formatTimestamp(invoice.voided_at)}` : "."}
          {" "}THE ORIGINAL NUMBERS BELOW REMAIN VISIBLE. THE SUPPLIER REFERENCE
          IS FREE TO REISSUE.
          {invoice.void_reason ? ` REASON: ${invoice.void_reason}` : ""}
        </div>
      ) : null}
      {invoice.is_late ? (
        <div className="error-state" role="alert" data-testid="invoice-late-notice">
          [!] LATE INVOICE — DOCUMENT DATE {invoice.document_date} IS PRESERVED;
          POSTED IN ACCOUNTING PERIOD {invoice.accounting_date}.
        </div>
      ) : null}
      {overallMatch === "PRICE_VARIANCE" && !isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-variance-notice">
          [!] PRICE VARIANCE FLAGGED BY THE THREE-WAY MATCH — POSTING WAS NOT
          BLOCKED. THE DIFFERENCE POSTED TO PURCHASE PRICE VARIANCE.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-match-title">
            <PanelHead
              title="THREE-WAY MATCH"
              id="invoice-match-title"
              meta={matchQuery.isPending ? "LOADING" : matchResultLabel(overallMatch)}
            />
            <PanelBody>
              <p className="doc-summary-note" data-testid="invoice-match-overall">
                OVERALL RESULT:{" "}
                <StatusPill
                  tone={matchResultTone(overallMatch)}
                  done={overallMatch === "MATCHED"}
                >
                  {matchResultLabel(overallMatch)}
                </StatusPill>{" "}
                {overallMatch === "PRICE_VARIANCE"
                  ? "— FLAGGED, NOT BLOCKING. VARIANCES POST TO PPV."
                  : overallMatch === "MATCHED"
                    ? "— INVOICED COSTS AGREE WITH THE RECEIPT COSTS WITHIN TOLERANCE."
                    : ""}
              </p>
              {matchQuery.isError ? (
                <p className="doc-summary-note">
                  MATCH DETAIL UNAVAILABLE — PER-LINE RESULTS BELOW COME FROM
                  THE INVOICE LINES.
                </p>
              ) : null}
              <p className="doc-summary-note">
                {varianceLines.length > 0
                  ? `${varianceLines.length} LINE(S) WITH VARIANCE`
                  : "NO LINE VARIANCES"}
              </p>
            </PanelBody>
            {matchLines.length > 0 ? (
              <DataTable
                columns={matchLineColumns}
                rows={matchLines}
                getRowKey={(row) => row.id}
                caption="Per-line three-way match results with invoiced and expected costs."
                emptyTitle="NO MATCH LINES"
                emptyMessage="THIS INVOICE HAS NO MATCH LINES."
              />
            ) : null}
          </Panel>

          <Panel aria-labelledby="invoice-detail-lines-title">
            <PanelHead
              title="INVOICE LINES"
              id="invoice-detail-lines-title"
              meta={`${String(invoice.lines.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={lineColumns}
              rows={invoice.lines}
              getRowKey={(row) => row.id}
              caption="Invoiced lines with quantities, invoiced and expected costs, VAT, match results and expense accounts."
              emptyTitle="NO INVOICE LINES"
              emptyMessage="THIS INVOICE HAS NO LINES."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {invoice.lines.some((line) => !line.is_stock_line)
                    ? "NON-STOCK LINES POST TO THE PURCHASE EXPENSE ACCOUNT SHOWN; STOCK LINES CLEAR GRNI."
                    : "STOCK LINES CLEAR GRNI AT RECEIPT COST; THE COST DIFFERENCE POSTS TO PPV."}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>LINES NET</dt>
                    <dd>{formatMoneyGBP(invoice.line_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>LINES VAT</dt>
                    <dd>{formatMoneyGBP(invoice.line_vat_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>CHARGES NET</dt>
                    <dd>{formatMoneyGBP(invoice.charge_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>CHARGES VAT</dt>
                    <dd>{formatMoneyGBP(invoice.charge_vat_total)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>TOTAL</dt>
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
              title="CHARGES"
              id="invoice-detail-charges-title"
              meta={
                invoice.charges.length > 0
                  ? `${invoice.charges.length} COPIED · POSTED TO EXPENSE`
                  : "NONE COPIED"
              }
            />
            <DataTable
              columns={chargeColumns}
              rows={invoice.charges}
              getRowKey={(row) => row.id}
              caption="Charges copied from the purchase order or goods receipts and posted to expense, with any override."
              emptyTitle="NO CHARGES"
              emptyMessage="THIS INVOICE COPIED NO CHARGES."
            />
          </Panel>

          <Panel aria-labelledby="invoice-payments-title">
            <PanelHead
              title="PAYMENTS ALLOCATED"
              id="invoice-payments-title"
              meta={
                canViewPayments
                  ? supplierPaymentsQuery.isPending
                    ? "LOADING"
                    : `${invoicePaymentRows.length} ALLOCATIONS`
                  : "P2P"
              }
            />
            {canViewPayments ? (
              <>
                <PanelBody>
                  <p className="doc-summary-note" data-testid="invoice-open-balance">
                    OPEN BALANCE{" "}
                    <strong>
                      {formatMoneyGBP(
                        openBalance(invoice.grand_total, invoiceAllocatedTotal),
                      )}
                    </strong>{" "}
                    OF {formatMoneyGBP(invoice.grand_total)} · ALLOCATED{" "}
                    {formatMoneyGBP(invoiceAllocatedTotal)}
                    {invoice.status === "PAID"
                      ? " · SETTLED IN FULL"
                      : invoice.status === "PARTIALLY_PAID"
                        ? " · PARTLY PAID"
                        : ""}
                  </p>
                </PanelBody>
                <DataTable
                  columns={paymentColumns}
                  rows={invoicePaymentRows}
                  getRowKey={(row) => row.allocation.id}
                  caption="Payments allocated to this invoice with source, amount and live or reversed state."
                  emptyTitle="NO PAYMENTS ALLOCATED"
                  emptyMessage="NO PAYMENT OR SUPPLIER CREDIT HAS SETTLED THIS INVOICE YET."
                />
              </>
            ) : (
              <PanelBody>
                <p className="doc-summary-note">
                  PAYMENT ALLOCATIONS NEED purchasing:payment:view. OPEN
                  BALANCE {formatMoneyGBP(invoice.grand_total)} BEFORE ANY
                  ALLOCATION.
                </p>
              </PanelBody>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Purchase invoice rail">
          <Panel aria-labelledby="invoice-detail-meta-title">
            <PanelHead title="INVOICE" id="invoice-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>PURCHASE ORDER</dt>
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
                  <dt>SUPPLIER</dt>
                  <dd>
                    {supplier ? `${supplier.code} · ${supplier.name}` : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>WAREHOUSE</dt>
                  <dd>
                    {warehouse
                      ? `${warehouse.code}${warehouse.name ? ` · ${warehouse.name}` : ""}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>SUPPLIER REFERENCE</dt>
                  <dd>{invoice.invoice_reference}</dd>
                </div>
                <div className="kv">
                  <dt>DOCUMENT DATE</dt>
                  <dd>{invoice.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>ACCOUNTING DATE</dt>
                  <dd>
                    {invoice.accounting_date}
                    {invoice.is_late ? (
                      <span className="cell-sub"> [!] LATE</span>
                    ) : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>LATE</dt>
                  <dd>{invoice.is_late ? "[ LATE ]" : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{invoice.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>{invoiceStatusLabel(invoice.status)}</dd>
                </div>
                <div className="kv">
                  <dt>MATCH</dt>
                  <dd>{matchResultLabel(overallMatch)}</dd>
                </div>
                <div className="kv">
                  <dt>JOURNAL</dt>
                  <dd>
                    {invoice.journal_entry_id
                      ? (journal?.journal_number ?? "POSTED")
                      : "—"}
                  </dd>
                </div>
                {invoice.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>REVERSAL JOURNAL</dt>
                    <dd>POSTED</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="invoice-detail-audit-title">
            <PanelHead title="AUDIT TRAIL" id="invoice-detail-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(invoice.created_at)} · {invoice.created_by}
                  </dd>
                </div>
                {isVoid ? (
                  <div className="kv">
                    <dt>VOIDED</dt>
                    <dd>
                      {formatTimestamp(invoice.voided_at)} ·{" "}
                      {invoice.voided_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UPDATED</dt>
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
            <span className="dialog-eyebrow">CONFIRM</span>
            <h2 id={voidTitleId} className="dialog-title">
              VOID PURCHASE INVOICE
            </h2>
            <p className="dialog-sub">
              {invoice.document_number} · {invoice.invoice_reference}
            </p>
            <p className="dialog-sub">
              THE JOURNAL POSTED WITH THIS INVOICE WILL BE REVERSED AND THE
              PURCHASE ORDER INVOICED QUANTITIES RESTORED. THE ORIGINAL
              NUMBERS STAY VISIBLE. THIS CANNOT BE UNDONE HERE.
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
              [!] {voidError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={voidReasonId}>REASON (OPTIONAL)</label>
            <Input
              id={voidReasonId}
              value={voidReason}
              autoComplete="off"
              maxLength={500}
              disabled={voidBusy}
              placeholder="E.G. WRONG SUPPLIER REFERENCE"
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
            [ CANCEL ]
          </Button>
          <Button
            variant="danger"
            disabled={voidBusy}
            onClick={() => void handleVoidConfirm()}
          >
            {voidBusy ? "[ VOIDING ... ]" : "[ VOID INVOICE ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
