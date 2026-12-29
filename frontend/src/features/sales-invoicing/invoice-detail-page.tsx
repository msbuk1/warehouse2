import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { AttachmentsPanel } from "@/features/attachments/attachments-panel";
import { downloadPdfBlob, generateSalesInvoicePdf } from "@/features/documents/api";
import { shipmentQueryOptions } from "@/features/fulfilment/queries";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { allAccountsQueryOptions, journalQueryOptions } from "@/features/ledger/queries";
import { formatMoneyGBP, normalizeMoney2dp } from "@/features/ledger/format";
import { paymentMethodsQueryOptions } from "@/features/partners/queries";
import { isValidMoneyAmount } from "@/features/purchasing/payment-constants";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import { trimDecimalZeros } from "@/features/charges/constants";
import { DisputePanel } from "@/features/credit-control/dispute-panel";
import type {
  SalesInvoiceChargeOut,
  SalesInvoiceLineOut,
  SalesInvoiceReceiptAllocationOut,
  WriteOffAllocationOut,
} from "./api";
import {
  chargeSourceLabel,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  createWriteOffAndInvalidate,
  reverseWriteOffAndInvalidate,
  salesInvoiceQueryOptions,
  salesInvoicesQueryOptions,
  voidSalesInvoiceAndInvalidate,
  writeOffsQueryOptions,
} from "./queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface InvoiceDetailPageProps {
  salesInvoiceId: string;
  canVoid: boolean;
  /** sales:invoice:edit — gates adding attachments. */
  canEdit?: boolean;
  canCredit: boolean;
  canWriteoff: boolean;
  /** sales:creditcontrol:manage — gates open/close dispute actions. */
  canManageCreditControl?: boolean;
  /** sales:creditcontrol:view — gates the dispute panel read. */
  canViewCreditControl?: boolean;
}

/**
 * Issued sales invoice / credit note (feature 17): frozen lines and
 * charges with sources, server-derived open balance, snapshotted AR
 * control account resolved to code · name, posting journal, receipts
 * and credit applications received, and write-offs with reversal.
 * Corrections are void / credit note / reverse — never edits.
 */
export function InvoiceDetailPage({
  salesInvoiceId,
  canVoid,
  canEdit = false,
  canCredit,
  canWriteoff,
  canManageCreditControl = false,
  canViewCreditControl = false,
}: InvoiceDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const detailQuery = useQuery(salesInvoiceQueryOptions(salesInvoiceId));
  const invoice = detailQuery.data?.data ?? null;
  const isCreditNote = invoice?.invoice_type === "CREDIT_NOTE";
  const isVoid = invoice?.status === "VOID";

  const soQuery = useQuery({
    ...salesOrderQueryOptions(invoice?.sales_order_id ?? ""),
    retry: false,
  });
  const soLineNumberById = useMemo(
    () =>
      new Map(
        (soQuery.data?.data.lines ?? []).map((row) => [row.id, row.line_number]),
      ),
    [soQuery.data?.data.lines],
  );

  const accountsQuery = useQuery({ ...allAccountsQueryOptions({}), retry: false });
  const accountById = useMemo(
    () => new Map((accountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [accountsQuery.data?.data],
  );
  const arControl = invoice ? accountById.get(invoice.ar_control_account_id) : undefined;

  const journalQuery = useQuery({
    ...journalQueryOptions(invoice?.journal_entry_id ?? ""),
    retry: false,
  });
  const reversalJournalQuery = useQuery({
    ...journalQueryOptions(invoice?.reversal_journal_entry_id ?? ""),
    retry: false,
  });

  const originalQuery = useQuery({
    ...salesInvoiceQueryOptions(invoice?.original_invoice_id ?? ""),
    retry: false,
  });

  const shipmentDetailQueries = useQueries({
    queries: (invoice?.shipment_ids ?? []).map((id) => shipmentQueryOptions(id)),
  });
  const shipmentNumberById = useMemo(() => {
    const map = new Map<string, string>();
    (invoice?.shipment_ids ?? []).forEach((id, index) => {
      const number = shipmentDetailQueries[index]?.data?.data.document_number;
      if (number) map.set(id, number);
    });
    return map;
  }, [invoice?.shipment_ids, shipmentDetailQueries]);

  const methodsQuery = useQuery(paymentMethodsQueryOptions({ pageSize: 100 }));
  void methodsQuery;

  // Credit notes applied to this invoice.
  const creditNotesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      invoiceType: "CREDIT_NOTE",
      customerId: invoice?.customer_id,
      pageSize: 100,
    }),
    enabled: Boolean(invoice?.customer_id) && !isCreditNote,
    retry: false,
  });
  const appliedCreditNotes = useMemo(
    () =>
      (creditNotesQuery.data?.data ?? []).filter(
        (row) => row.original_invoice_id === salesInvoiceId && row.status !== "VOID",
      ),
    [creditNotesQuery.data?.data, salesInvoiceId],
  );

  const writeOffsQuery = useQuery(writeOffsQueryOptions(salesInvoiceId, Boolean(invoice)));
  const writeOffs = writeOffsQuery.data ?? [];

  // Invoice PDF ---------------------------------------------------------------
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const handleInvoicePdf = async () => {
    if (!invoice || pdfBusy) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      const blob = await generateSalesInvoicePdf(invoice.id);
      downloadPdfBlob(blob, `${invoice.document_number}.pdf`);
      showToast(t("sales-invoicing.pdf-saved-to-attachments", "PDF saved to attachments."));
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    } catch (error) {
      setPdfError(apiErrorMessage(error, t("sales-invoicing.the-pdf-could-not-be-generated", "The PDF could not be generated.")));
    } finally {
      setPdfBusy(false);
    }
  };

  // Void dialog -------------------------------------------------------------
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const handleVoidConfirm = async () => {
    if (!invoice || voidBusy) return;
    setVoidBusy(true);
    setVoidError(null);
    try {
      await voidSalesInvoiceAndInvalidate(queryClient, invoice.id, {});
      setVoidOpen(false);
      showToast(t("sales-invoicing.sales-invoice-voided", "Sales invoice voided."));
    } catch (error) {
      setVoidError(apiErrorMessage(error, t(
        "sales-invoicing.the-sales-invoice-could-not-be-voided",
        "The sales invoice could not be voided.",
      )));
    } finally {
      setVoidBusy(false);
    }
  };

  // Write-off dialog ---------------------------------------------------------
  const [writeoffOpen, setWriteoffOpen] = useState(false);
  const [woAmount, setWoAmount] = useState("");
  const [woCode, setWoCode] = useState("");
  const [woText, setWoText] = useState("");
  const [woBusy, setWoBusy] = useState(false);
  const [woError, setWoError] = useState<string | null>(null);
  const woTitleId = useId();
  const woAmountId = useId();
  const woCodeId = useId();
  const woTextId = useId();

  const openWriteoff = () => {
    if (!invoice) return;
    const normalizedOpenBalance = normalizeMoney2dp(invoice.open_balance);
    setWoAmount(
      isValidMoneyAmount(normalizedOpenBalance) ? normalizedOpenBalance : "",
    );
    setWoCode("");
    setWoText("");
    setWoError(null);
    setWriteoffOpen(true);
  };
  const woAmountValid = isValidMoneyAmount(woAmount);
  const woCanSubmit =
    woAmountValid &&
    woCode.trim() !== "" &&
    woText.trim() !== "" &&
    !woBusy;

  const handleWriteoffConfirm = async () => {
    if (!invoice || !woCanSubmit) return;
    setWoBusy(true);
    setWoError(null);
    try {
      await createWriteOffAndInvalidate(queryClient, invoice.id, {
        amount: woAmount.trim(),
        reason_code: woCode.trim(),
        reason_text: woText.trim(),
      });
      setWriteoffOpen(false);
      showToast(t("sales-invoicing.write-off-posted", "Write-off posted."));
    } catch (error) {
      setWoError(apiErrorMessage(error, t("sales-invoicing.the-write-off-could-not-be-posted", "The write-off could not be posted.")));
    } finally {
      setWoBusy(false);
    }
  };

  // Reverse write-off dialog ---------------------------------------------------
  const [reverseTarget, setReverseTarget] = useState<WriteOffAllocationOut | null>(null);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const handleReverseConfirm = async () => {
    if (!reverseTarget || reverseBusy) return;
    setReverseBusy(true);
    setReverseError(null);
    try {
      await reverseWriteOffAndInvalidate(
        queryClient,
        reverseTarget.id,
        salesInvoiceId,
        {},
      );
      setReverseTarget(null);
      showToast(t("sales-invoicing.write-off-reversed", "Write-off reversed."));
    } catch (error) {
      setReverseError(apiErrorMessage(error, t("sales-invoicing.the-write-off-could-not-be-reversed", "The write-off could not be reversed.")));
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending && !invoice) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.sales-invoice", "Sales invoice")}
          subtitle={t("sales-invoicing.loading-sales-invoice", "Loading sales invoice")}
          breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.sales-invoices", "Sales invoices"), to: "/sales/sales-invoices" }, { label: t("common.document", "Document") }]}
        />
        <div className="empty-state">
          <strong>{t("sales-invoicing.loading-sales-invoice", "Loading sales invoice")}</strong>
          {t("sales-invoicing.reading-the-invoice", "Reading the invoice.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !invoice) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.sales-invoice", "Sales invoice")}
          subtitle={t(
            "sales-invoicing.the-sales-invoice-could-not-be-loaded",
            "The sales invoice could not be loaded",
          )}
          breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.sales-invoices", "Sales invoices"), to: "/sales/sales-invoices" }, { label: t("common.document", "Document") }]}
        />
        <Panel aria-labelledby="invoice-load-error-title">
          <PanelHead title={t("sales-invoicing.sales-invoice", "Sales invoice")} id="invoice-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, t(
                "sales-invoicing.the-sales-invoice-could-not-be-loaded-2",
                "The sales invoice could not be loaded.",
              ))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-invoices">
                {t("sales-invoicing.back-to-sales-invoices", "Back to sales invoices")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const canVoidNow =
    canVoid &&
    !isVoid &&
    (invoice.status === "ISSUED" || invoice.status === "PARTIALLY_PAID");
  const canWriteoffNow =
    canWriteoff &&
    !isCreditNote &&
    !isVoid &&
    (invoice.status === "ISSUED" || invoice.status === "PARTIALLY_PAID");
  const soNumber = soQuery.data?.data.document_number ?? null;
  const shipmentLabel = (id: string) => shipmentNumberById.get(id) ?? null;

  const lineColumns: DataTableColumn<SalesInvoiceLineOut>[] = [
    {
      key: "line",
      header: t("common.line", "Line"),
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => (
        <span>
          <span className="sku">{row.product_sku}</span>
          <span className="cell-sub"> · {row.product_description}</span>
        </span>
      ),
    },
    {
      key: "soLine",
      header: t("sales-invoicing.so-line", "SO line"),
      render: (row) => {
        const n = soLineNumberById.get(row.sales_order_line_id);
        return n !== undefined ? String(n).padStart(2, "0") : "—";
      },
    },
    {
      key: "shipment",
      header: t("sales-invoicing.shipment", "Shipment"),
      render: (row) => {
        if (!row.shipment_line_id) {
          return row.is_stock_line ? "—" : t("sales-invoicing.non-stock-no-shipment", "Non-stock — no shipment");
        }
        const label = invoice.shipment_ids
          .map((id) => shipmentLabel(id))
          .find(Boolean);
        return label ?? "DISPATCHED";
      },
    },
    {
      key: "quantity",
      header: t("sales-invoicing.qty-this-document", "Qty, this document"),
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "price",
      header: t("common.unit-price", "Unit price"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_price),
    },
    {
      key: "discount",
      header: t("common.disc", "Disc %"),
      numeric: true,
      render: (row) => trimDecimalZeros(row.discount_percent),
    },
    {
      key: "vatRate",
      header: t("sales-invoicing.vat-2", "VAT %"),
      numeric: true,
      render: (row) => trimDecimalZeros(row.vat_rate_pct),
    },
    {
      key: "net",
      header: t("sales-invoicing.net", "Net"),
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
      header: t("sales-invoicing.gross", "Gross"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
  ];

  const chargeColumns: DataTableColumn<SalesInvoiceChargeOut>[] = [
    {
      key: "definition",
      header: t("common.charge", "Charge"),
      render: (row) => (
        <span>
          {row.definition_name ?? row.definition_code}
          <span className="cell-sub"> · {row.definition_code}</span>
        </span>
      ),
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => chargeSourceLabel(row),
    },
    { key: "basis", header: t("common.basis", "Basis"), render: (row) => sentenceCase(row.basis) },
    { key: "appliesPer", header: t("common.applies-per", "Applies per"), render: (row) => sentenceCase(row.applies_per) },
    {
      key: "amount",
      header: t("sales-invoicing.net", "Net"),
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
      header: t("sales-invoicing.gross", "Gross"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
  ];

  const receiptAllocations = invoice.receipt_allocations ?? [];
  const receiptAllocationColumns: DataTableColumn<SalesInvoiceReceiptAllocationOut>[] = [
    {
      key: "receipt",
      header: t("sales-invoicing.receipt", "Receipt #"),
      render: (row) => {
        if (!row.source_document_number) return "—";
        return row.source_payment_id ? (
          <Link
            className="row-link"
            to="/sales/customer-receipts/$paymentId"
            params={{ paymentId: row.source_payment_id }}
          >
            {row.source_document_number}
          </Link>
        ) : (
          row.source_document_number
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
      render: (row) => (
        <span data-testid={`invoice-receipt-amount-${row.id}`}>{formatMoneyGBP(row.amount)}</span>
      ),
    },
    {
      key: "unallocated",
      header: t("sales-invoicing.unallocated", "Unallocated"),
      numeric: true,
      render: (row) =>
        row.receipt_unallocated_amount === null ? (
          "—"
        ) : (
          <span data-testid={`invoice-receipt-unallocated-${row.id}`}>
            {formatMoneyGBP(row.receipt_unallocated_amount)}
          </span>
        ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.status === "ACTIVE" ? "default" : "danger"}>{row.status}</StatusPill>
      ),
    },
  ];

  const docKind = isCreditNote ? t("sales-invoicing.credit-note-2", "Credit note") : t("sales-invoicing.sales-invoice", "Sales invoice");
  const customerLabelText = [invoice.customer_code, invoice.customer_name]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageHeader
        documentRail
        title={invoice.document_number}
        subtitle={[
          docKind,
          invoiceStatusLabel(invoice.status),
          customerLabelText || undefined,
          invoice.currency_code,
        ]
          .filter(Boolean)
          .join(" · ")}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          {
            label: isCreditNote ? t("sales-invoicing.credit-notes", "Credit notes") : t("sales-invoicing.sales-invoices", "Sales invoices"),
            to: isCreditNote ? "/sales/credit-notes" : "/sales/sales-invoices",
          },
          { label: invoice.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={invoiceStatusTone(invoice.status)} done={invoice.status === "PAID"}>
                {invoiceStatusLabel(invoice.status)}
              </StatusPill>
            </span>
            <Link className="btn" to={isCreditNote ? "/sales/credit-notes" : "/sales/sales-invoices"}>
              {t("common.back", "Back")}
            </Link>
            {!isCreditNote && canCredit && !isVoid ? (
              <Link
                className="btn"
                to="/sales/credit-notes/new"
                search={{ originalInvoiceId: invoice.id }}
              >
                {t("sales-invoicing.credit-note-2", "Credit note")}
              </Link>
            ) : null}
            {canWriteoffNow ? (
              <Button type="button" onClick={openWriteoff} data-testid="invoice-writeoff-open">
                {t("sales-invoicing.write-off", "Write off")}
              </Button>
            ) : null}
            {!isVoid ? (
              <Button
                type="button"
                disabled={pdfBusy}
                onClick={() => void handleInvoicePdf()}
              >
                {pdfBusy
                  ? t("common.action-generating", "Generating…")
                  : isCreditNote
                    ? t("sales-invoicing.credit-note-pdf", "Credit note PDF")
                    : t("sales-invoicing.invoice-pdf", "Invoice PDF")}
              </Button>
            ) : null}
            {canVoidNow ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setVoidError(null);
                  setVoidOpen(true);
                }}
              >
                {t("sales-invoicing.action-void", "Void")}
              </Button>
            ) : null}
          </>
        }
      />

      {pdfError ? (
        <div className="error-state" role="alert">
          {pdfError}
        </div>
      ) : null}

      {isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-void-notice">
          {t("sales-invoicing.this-document-has-been-voided-voided-by-voided-at", "This document has been voided{voidedBy}{voidedAt} It is excluded from VAT and aging.", { voidedBy: invoice.voided_by ? ` ${t("sales-invoicing.by-voided-by", "by {voidedBy}", { voidedBy: invoice.voided_by })}` : "", voidedAt: invoice.voided_at ? ` ${t(
            "sales-invoicing.on-voided-at",
            "on {voidedAt}.",
            { voidedAt: formatTimestamp(invoice.voided_at) },
          )}` : "." })}
          {invoice.void_reason ? ` ${t(
            "sales-invoicing.reason-void-reason",
            "Reason: {voidReason}",
            { voidReason: invoice.void_reason },
          )}` : ""}
        </div>
      ) : null}

      {isCreditNote ? (
        <Panel aria-labelledby="credit-split-title">
          <PanelHead title={t("sales-invoicing.credit-application", "Credit application")} id="credit-split-title" meta={t("sales-invoicing.applied-first", "Applied first")} />
          <PanelBody>
            <dl>
              <div className="kv">
                <dt>{t("sales-invoicing.applied-to-original-invoice", "Applied to original invoice")}</dt>
                <dd data-testid="credit-note-applied-amount">
                  {formatMoneyGBP(invoice.applied_amount)}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("sales-invoicing.excess-to-customer-credit", "Excess to customer credit")}</dt>
                <dd data-testid="credit-note-unapplied-amount">
                  {formatMoneyGBP(invoice.unapplied_amount)}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("sales-invoicing.credit-note-total", "Credit note total")}</dt>
                <dd data-testid="credit-note-grand-total">
                  {formatMoneyGBP(invoice.grand_total)}
                </dd>
              </div>
            </dl>
            <p className="doc-summary-note">
              {t(
                "sales-invoicing.the-credit-reduces-the-original-invoice-balance",
                "The credit reduces the original invoice balance first. Any excess is held as unapplied customer credit on the account until it is applied to an invoice.",
              )}
            </p>
          </PanelBody>
        </Panel>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-meta-title">
            <PanelHead title={t("common.document", "Document")} id="invoice-meta-title" meta={invoice.currency_code} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.customer", "Customer")}</span>
                <span className="doc-meta-value">{customerLabelText || "—"}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.sales-order", "Sales order")}</span>
                <span className="doc-meta-value">
                  {soNumber ? (
                    <Link
                      className="row-link"
                      to="/sales/sales-orders/$salesOrderId"
                      params={{ salesOrderId: invoice.sales_order_id }}
                    >
                      {soNumber}
                    </Link>
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.shipments", "Shipments")}</span>
                <span className="doc-meta-value" data-testid="invoice-shipments">
                  {invoice.shipment_ids.length === 0
                    ? t("sales-invoicing.non-stock-only", "— non-stock only")
                    : invoice.shipment_ids.map((id, index) => {
                        const label = shipmentLabel(id);
                        return label ? (
                          <span key={id}>
                            {index > 0 ? " · " : ""}
                            <Link
                              className="row-link"
                              to="/sales/shipments/$shipmentId"
                              params={{ shipmentId: id }}
                            >
                              {label}
                            </Link>
                          </span>
                        ) : (
                          <span key={id}>{index > 0 ? t("sales-invoicing.dispatched", "· dispatched") : t("sales-invoicing.dispatched-2", "dispatched")}</span>
                        );
                      })}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.ar-control-account", "AR control account")}</span>
                <span className="doc-meta-value" data-testid="invoice-ar-control">
                  {arControl
                    ? `${arControl.code} · ${arControl.name}`
                    : "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.document-date-tax-point", "Document date, tax point")}</span>
                <span className="doc-meta-value">{invoice.document_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.accounting-date", "Accounting date")}</span>
                <span className="doc-meta-value">{invoice.accounting_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.due-date", "Due date")}</span>
                <span className="doc-meta-value" data-testid="invoice-due-date">
                  {invoice.due_date}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.posting-journal", "Posting journal")}</span>
                <span className="doc-meta-value" data-testid="invoice-journal">
                  {invoice.journal_entry_id ? (
                    journalQuery.data ? (
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: invoice.journal_entry_id }}
                      >
                        {journalQuery.data.journal_number}
                      </Link>
                    ) : (
                      t("common.posted", "Posted")
                    )
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {isCreditNote ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("sales-invoicing.original-invoice", "Original invoice")}</span>
                  <span className="doc-meta-value">
                    {invoice.original_invoice_id ? (
                      originalQuery.data?.data ? (
                        <Link
                          className="row-link"
                          to="/sales/sales-invoices/$salesInvoiceId"
                          params={{ salesInvoiceId: invoice.original_invoice_id }}
                        >
                          {originalQuery.data.data.document_number}
                        </Link>
                      ) : (
                        "—"
                      )
                    ) : (
                      "—"
                    )}
                  </span>
                </div>
              ) : null}
              {invoice.reversal_journal_entry_id ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("sales-invoicing.reversal-journal", "Reversal journal")}</span>
                  <span className="doc-meta-value">
                    {reversalJournalQuery.data ? (
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: invoice.reversal_journal_entry_id }}
                      >
                        {reversalJournalQuery.data.journal_number}
                      </Link>
                    ) : (
                      t("common.posted", "Posted")
                    )}
                  </span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="invoice-lines-title">
            <PanelHead
              title={isCreditNote ? t("sales-invoicing.credit-note-lines", "Credit note lines") : t("sales-invoicing.invoice-lines", "Invoice lines")}
              id="invoice-lines-title"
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
                "sales-invoicing.invoice-lines-with-sku-description-sales-order",
                "Invoice lines with SKU, description, sales order line, shipment reference, quantities, price, discount, VAT and amounts.",
              )}
              emptyTitle={t("common.no-lines", "No lines")}
              emptyMessage={t("sales-invoicing.this-document-has-no-lines", "This document has no lines.")}
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {t(
                    "sales-invoicing.quantity-is-this-document-only-the-sales",
                    "Quantity is this document only; the sales order line carries cumulative invoiced quantity.",
                  )}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("sales-invoicing.line-net", "Line net")}</dt>
                    <dd>{formatMoneyGBP(invoice.line_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("sales-invoicing.line-vat", "Line VAT")}</dt>
                    <dd>{formatMoneyGBP(invoice.line_vat_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.charges-net", "Charges net")}</dt>
                    <dd>{formatMoneyGBP(invoice.charge_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("sales-invoicing.charges-vat", "Charges VAT")}</dt>
                    <dd>{formatMoneyGBP(invoice.charge_vat_total)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{isCreditNote ? t("sales-invoicing.credit-total", "Credit total") : t("sales-invoicing.gross-total", "Gross total")}</dt>
                    <dd data-testid="invoice-grand-total">
                      {formatMoneyGBP(invoice.grand_total)}
                    </dd>
                  </div>
                  {!isCreditNote ? (
                    <div className="totals-row is-total">
                      <dt>{t("common.open-balance", "Open balance")}</dt>
                      <dd data-testid="invoice-open-balance">
                        {formatMoneyGBP(invoice.open_balance)}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            </div>
          </Panel>

          {invoice.charges.length > 0 ? (
            <Panel aria-labelledby="invoice-charges-title">
              <PanelHead title={t("common.charges", "Charges")} id="invoice-charges-title" meta={t("sales-invoicing.copied-with-source", "Copied · With source")} />
              <DataTable
                columns={chargeColumns}
                rows={invoice.charges}
                getRowKey={(row) => row.id}
                caption={t(
                  "sales-invoicing.charges-copied-from-the-order-once-or",
                  "Charges copied from the order once or from the shipment, with source, net, VAT and gross.",
                )}
                emptyTitle={t("common.no-charges", "No charges")}
                emptyMessage={t(
                  "sales-invoicing.no-charges-were-copied-onto-this-document",
                  "No charges were copied onto this document.",
                )}
              />
            </Panel>
          ) : null}

          {!isCreditNote ? (
            <Panel aria-labelledby="invoice-receipts-title">
              <PanelHead title={t("sales-invoicing.receipts-received", "Receipts received")} id="invoice-receipts-title" meta={t("common.allocations", "Allocations")} />
              <PanelBody>
                {receiptAllocations.length === 0 ? (
                  <div className="empty-state">
                    <strong>{t("sales-invoicing.no-receipt-allocations", "No receipt allocations")}</strong>
                    {t(
                      "sales-invoicing.no-customer-receipt-has-been-allocated-to",
                      "No customer receipt has been allocated to this invoice yet.",
                    )}
                  </div>
                ) : (
                  <DataTable
                    columns={receiptAllocationColumns}
                    rows={receiptAllocations}
                    getRowKey={(row) => row.id}
                    caption={t(
                      "sales-invoicing.customer-receipt-allocations-against-this-invoice-including",
                      "Customer receipt allocations against this invoice, including credit-funded receipts, with the funding receipt, amount allocated and receipt balance still unallocated.",
                    )}
                  />
                )}
                {appliedCreditNotes.length > 0 ? (
                  <p className="doc-summary-note" data-testid="invoice-applied-credits">
                    {t("sales-invoicing.credit-applied", "Credit applied:")}{" "}
                    {appliedCreditNotes.map((row) => (
                      <span key={row.id}>
                        <Link
                          className="row-link"
                          to="/sales/sales-invoices/$salesInvoiceId"
                          params={{ salesInvoiceId: row.id }}
                        >
                          {row.document_number} {formatMoneyGBP(row.applied_amount)}
                        </Link>{" "}
                      </span>
                    ))}
                  </p>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="invoice-writeoffs-title">
            <PanelHead title={t("sales-invoicing.write-offs", "Write-offs")} id="invoice-writeoffs-title" meta={t("sales-invoicing.journal-reconciled", "Journal reconciled")} />
            {writeOffsQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.loading-write-offs", "Loading write-offs")}</strong>
              </div>
            ) : (
              <DataTable
                columns={[
                  {
                    key: "amount",
                    header: t("common.amount", "Amount"),
                    numeric: true,
                    render: (row) => formatMoneyGBP(row.amount),
                  },
                  {
                    key: "reason",
                    header: t("common.reason", "Reason"),
                    render: (row) => `${row.reason_code} — ${row.reason_text}`,
                  },
                  {
                    key: "status",
                    header: t("common.status", "Status"),
                    render: (row) => (
                      <StatusPill tone={row.status === "ACTIVE" ? "warning" : "danger"}>
                        {row.status}
                      </StatusPill>
                    ),
                  },
                  {
                    key: "journal",
                    header: t("common.journal", "Journal"),
                    render: (row) => (
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: row.journal_entry_id }}
                      >
                        {t("common.posted", "Posted")}
                      </Link>
                    ),
                  },
                  {
                    key: "actions",
                    header: t("common.actions", "Actions"),
                    render: (row) =>
                      canWriteoff && row.status === "ACTIVE" ? (
                        <button
                          type="button"
                          className="row-action"
                          aria-label={t(
                            "sales-invoicing.reverse-write-off-of-amount",
                            "Reverse write-off of {amount}",
                            { amount: formatMoneyGBP(row.amount) },
                          )}
                          onClick={() => {
                            setReverseError(null);
                            setReverseTarget(row);
                          }}
                        >
                          {t("common.action-reverse", "Reverse")}
                        </button>
                      ) : (
                        "—"
                      ),
                  },
                ]}
                rows={writeOffs}
                getRowKey={(row) => row.id}
                caption={t(
                  "sales-invoicing.write-off-allocations-against-this-invoice-with",
                  "Write-off allocations against this invoice with reason, status and journal.",
                )}
                emptyTitle={t("sales-invoicing.no-write-offs", "No write-offs")}
                emptyMessage={t(
                  "sales-invoicing.no-part-of-this-invoice-has-been",
                  "No part of this invoice has been written off.",
                )}
              />
            )}
          </Panel>

          <DisputePanel
            salesInvoiceId={salesInvoiceId}
            canView={canViewCreditControl || canManageCreditControl}
            canManage={canManageCreditControl}
          />

          <AttachmentsPanel
            recordType="sales_invoice"
            recordId={invoice.id}
            canUpload={canEdit}
          />
        </div>

        <aside className="rail" aria-label={t("sales-invoicing.invoice-rail", "Invoice rail")}>
          <Panel aria-labelledby="invoice-rail-title">
            <PanelHead title={t("common.document", "Document")} id="invoice-rail-title" meta={t("sales-invoicing.ar", "AR")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>{invoiceStatusLabel(invoice.status)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.currency", "Currency")}</dt>
                  <dd>{invoice.currency_code}</dd>
                </div>
                {!isCreditNote ? (
                  <div className="kv">
                    <dt>{t("common.open-balance", "Open balance")}</dt>
                    <dd data-testid="invoice-open-balance-rail">
                      {formatMoneyGBP(invoice.open_balance)}
                    </dd>
                  </div>
                ) : (
                  <>
                    <div className="kv">
                      <dt>{t("sales-invoicing.applied-to-original", "Applied to original")}</dt>
                      <dd>{formatMoneyGBP(invoice.applied_amount)}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("sales-invoicing.to-customer-credit", "To customer credit")}</dt>
                      <dd>{formatMoneyGBP(invoice.unapplied_amount)}</dd>
                    </div>
                  </>
                )}
                <div className="kv">
                  <dt>{t("sales-invoicing.ar-control", "AR control")}</dt>
                  <dd>{arControl ? `${arControl.code} · ${arControl.name}` : "—"}</dd>
                </div>
              </dl>
              <p className="checks-note">
                {t(
                  "sales-invoicing.issuing-posted-dr-ar-cr-revenue-and",
                  "Issuing posted Dr AR / Cr revenue and VAT. This document never posts COGS again.",
                )}
              </p>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="invoice-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="invoice-audit-title" meta={t("common.events", "Events")} />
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
                    <dt>{t("sales-invoicing.voided", "Voided")}</dt>
                    <dd>
                      {formatTimestamp(invoice.voided_at)} · {invoice.voided_by ?? "—"}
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

      <ConfirmDialog
        open={voidOpen}
        title={t("sales-invoicing.void-sales-invoice", "Void sales invoice")}
        description={t(
          "sales-invoicing.document-number-grand-total-voiding-posts-a-reversal-journal",
          "{documentNumber} · {grandTotal}. Voiding posts a reversal journal and excludes the document from VAT and aging. A live allocation blocks the void.",
          { documentNumber: invoice.document_number, grandTotal: formatMoneyGBP(invoice.grand_total) },
        )}
        confirmLabel={t("sales-invoicing.action-void", "Void")}
        busyLabel={t("sales-invoicing.action-voiding", "Voiding…")}
        busy={voidBusy}
        error={voidError}
        onConfirm={() => void handleVoidConfirm()}
        onClose={() => {
          if (!voidBusy) {
            setVoidOpen(false);
            setVoidError(null);
          }
        }}
      />

      <ConfirmDialog
        open={reverseTarget !== null}
        title={t("sales-invoicing.reverse-write-off", "Reverse write-off")}
        description={
          reverseTarget
            ? t(
              "sales-invoicing.amount-reason-code-reversing-posts-a-linked-reversal",
              "{amount} · {reasonCode}. Reversing posts a linked reversal, removes the allocation and reopens the invoice.",
              { amount: formatMoneyGBP(reverseTarget.amount), reasonCode: reverseTarget.reason_code },
            )
            : ""
        }
        confirmLabel={t("common.action-reverse", "Reverse")}
        busyLabel={t("sales-invoicing.action-reversing", "Reversing…")}
        busy={reverseBusy}
        error={reverseError}
        onConfirm={() => void handleReverseConfirm()}
        onClose={() => {
          if (!reverseBusy) {
            setReverseTarget(null);
            setReverseError(null);
          }
        }}
      />

      <Dialog
        open={writeoffOpen}
        onClose={() => {
          if (!woBusy) {
            setWriteoffOpen(false);
            setWoError(null);
          }
        }}
        aria-labelledby={woTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("sales-invoicing.write-off-2", "Write-off")}</span>
            <h2 id={woTitleId} className="dialog-title">
              {t("sales-invoicing.write-off-invoice-balance", "Write off invoice balance")}
            </h2>
            <p className="dialog-sub">
              {invoice.document_number} · {t(
                "sales-invoicing.open-open-balance",
                "Open {openBalance}",
                { openBalance: formatMoneyGBP(invoice.open_balance) },
              )}
            </p>
            <p className="dialog-sub">
              {t(
                "sales-invoicing.posts-dr-write-off-expense-cr-ar",
                "Posts Dr write-off expense / Cr AR. A full write-off marks the invoice written off; a partial write-off keeps the invoice open. No VAT relief is claimed.",
              )}
            </p>
          </div>
          <IconButton
            label={t("sales-invoicing.close-write-off-dialog", "Close write-off dialog")}
            size="sm"
            onClick={() => {
              if (!woBusy) setWriteoffOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {woError ? (
            <div className="error-state" role="alert">
              {woError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={woAmountId}>{t("sales-invoicing.amount", "Amount *")}</label>
            <Input
              id={woAmountId}
              aria-label={t("sales-invoicing.write-off-amount", "Write-off amount")}
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={woAmount}
              autoComplete="off"
              disabled={woBusy}
              aria-invalid={woAmount.trim() !== "" && !woAmountValid ? true : undefined}
              onChange={(event) => setWoAmount(event.target.value)}
            />
            {woAmount.trim() !== "" && !woAmountValid ? (
              <p className="field-error">{t("sales-invoicing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}</p>
            ) : (
              <p className="field-hint">{t("sales-invoicing.cannot-exceed-the-open-balance", "Cannot exceed the open balance")}</p>
            )}
          </div>
          <div className="field">
            <label htmlFor={woCodeId}>{t("sales-invoicing.reason-code", "Reason code *")}</label>
            <Input
              id={woCodeId}
              aria-label={t("sales-invoicing.write-off-reason-code", "Write-off reason code")}
              value={woCode}
              autoComplete="off"
              maxLength={50}
              disabled={woBusy}
              placeholder={t("sales-invoicing.e-g-bad-debt", "e.g. BAD_DEBT")}
              aria-invalid={woCode.trim() === "" ? true : undefined}
              onChange={(event) => setWoCode(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={woTextId}>{t("sales-invoicing.reason-text", "Reason text *")}</label>
            <Input
              id={woTextId}
              aria-label={t("sales-invoicing.write-off-reason-text", "Write-off reason text")}
              value={woText}
              autoComplete="off"
              maxLength={500}
              disabled={woBusy}
              placeholder={t("sales-invoicing.why-this-balance-is-written-off", "Why this balance is written off")}
              aria-invalid={woText.trim() === "" ? true : undefined}
              onChange={(event) => setWoText(event.target.value)}
            />
            {woCode.trim() === "" || woText.trim() === "" ? (
              <p className="field-error" data-testid="writeoff-reason-required">
                {t(
                  "sales-invoicing.reason-code-and-reason-text-are-both",
                  "Reason code and reason text are both required",
                )}
              </p>
            ) : null}
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setWriteoffOpen(false);
              setWoError(null);
            }}
            disabled={woBusy}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!woCanSubmit}
            data-testid="writeoff-submit"
            onClick={() => void handleWriteoffConfirm()}
          >
            {woBusy ? t("common.action-posting", "Posting…") : t("sales-invoicing.post-write-off", "Post write-off")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
