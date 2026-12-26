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
import {
  paymentQueryOptions,
  paymentsQueryOptions,
} from "@/features/purchasing/payment-queries";
import { isValidMoneyAmount } from "@/features/purchasing/payment-constants";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import { trimDecimalZeros } from "@/features/charges/constants";
import { DisputePanel } from "@/features/credit-control/dispute-panel";
import type {
  SalesInvoiceChargeOut,
  SalesInvoiceLineOut,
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

  // Receipt allocations received against this invoice.
  const receiptsListQuery = useQuery({
    ...paymentsQueryOptions({
      customerId: invoice?.customer_id,
      paymentType: "RECEIPT",
      pageSize: 100,
    }),
    enabled: Boolean(invoice?.customer_id) && !isCreditNote,
    retry: false,
  });
  const receiptIds = useMemo(
    () =>
      (receiptsListQuery.data?.data ?? [])
        .filter((row) => row.status === "POSTED")
        .map((row) => row.id),
    [receiptsListQuery.data?.data],
  );
  const receiptDetailQueries = useQueries({
    queries: receiptIds.map((id) => paymentQueryOptions(id)),
  });
  const receiptAllocations = useMemo(() => {
    const rows: Array<{
      id: string;
      documentNumber: string;
      paymentId: string;
      sourceType: string;
      amount: string;
      status: string;
    }> = [];
    for (const q of receiptDetailQueries) {
      const payment = q.data?.data;
      if (!payment) continue;
      for (const allocation of payment.allocations) {
        if (allocation.sales_invoice_id === salesInvoiceId) {
          rows.push({
            id: allocation.id,
            documentNumber: payment.document_number,
            paymentId: payment.id,
            sourceType: allocation.source_type,
            amount: allocation.amount,
            status: allocation.status,
          });
        }
      }
    }
    return rows;
  }, [receiptDetailQueries, salesInvoiceId]);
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
      showToast("PDF SAVED TO ATTACHMENTS.");
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    } catch (error) {
      setPdfError(apiErrorMessage(error, "THE PDF COULD NOT BE GENERATED."));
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
      showToast("SALES INVOICE VOIDED.");
    } catch (error) {
      setVoidError(apiErrorMessage(error, "THE SALES INVOICE COULD NOT BE VOIDED."));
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
      showToast("WRITE-OFF POSTED.");
    } catch (error) {
      setWoError(apiErrorMessage(error, "THE WRITE-OFF COULD NOT BE POSTED."));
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
      showToast("WRITE-OFF REVERSED.");
    } catch (error) {
      setReverseError(apiErrorMessage(error, "THE WRITE-OFF COULD NOT BE REVERSED."));
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending && !invoice) {
    return (
      <>
        <PageHeader
          title="SALES INVOICE"
          subtitle="LOADING SALES INVOICE"
          breadcrumbs={[{ label: "SALES" }, { label: "SALES INVOICES", to: "/sales/sales-invoices" }, { label: "DOCUMENT" }]}
        />
        <div className="empty-state">
          <strong>LOADING SALES INVOICE</strong>
          READING THE INVOICE.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !invoice) {
    return (
      <>
        <PageHeader
          title="SALES INVOICE"
          subtitle="THE SALES INVOICE COULD NOT BE LOADED"
          breadcrumbs={[{ label: "SALES" }, { label: "SALES INVOICES", to: "/sales/sales-invoices" }, { label: "DOCUMENT" }]}
        />
        <Panel aria-labelledby="invoice-load-error-title">
          <PanelHead title="SALES INVOICE" id="invoice-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(detailQuery.error, "THE SALES INVOICE COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-invoices">
                [ BACK TO SALES INVOICES ]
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
      header: "LINE",
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => (
        <span>
          <span className="sku">{row.product_sku}</span>
          <span className="cell-sub"> · {row.product_description}</span>
        </span>
      ),
    },
    {
      key: "soLine",
      header: "SO LINE",
      render: (row) => {
        const n = soLineNumberById.get(row.sales_order_line_id);
        return n !== undefined ? String(n).padStart(2, "0") : "—";
      },
    },
    {
      key: "shipment",
      header: "SHIPMENT",
      render: (row) => {
        if (!row.shipment_line_id) {
          return row.is_stock_line ? "—" : "NON-STOCK — NO SHIPMENT";
        }
        const label = invoice.shipment_ids
          .map((id) => shipmentLabel(id))
          .find(Boolean);
        return label ?? "DISPATCHED";
      },
    },
    {
      key: "quantity",
      header: "QTY (THIS DOCUMENT)",
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "price",
      header: "UNIT PRICE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_price),
    },
    {
      key: "discount",
      header: "DISC %",
      numeric: true,
      render: (row) => trimDecimalZeros(row.discount_percent),
    },
    {
      key: "vatRate",
      header: "VAT %",
      numeric: true,
      render: (row) => trimDecimalZeros(row.vat_rate_pct),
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
  ];

  const chargeColumns: DataTableColumn<SalesInvoiceChargeOut>[] = [
    {
      key: "definition",
      header: "CHARGE",
      render: (row) => (
        <span>
          {row.definition_name ?? row.definition_code}
          <span className="cell-sub"> · {row.definition_code}</span>
        </span>
      ),
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => chargeSourceLabel(row),
    },
    { key: "basis", header: "BASIS", render: (row) => row.basis },
    { key: "appliesPer", header: "APPLIES PER", render: (row) => row.applies_per },
    {
      key: "amount",
      header: "NET",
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
  ];

  const docKind = isCreditNote ? "CREDIT NOTE" : "SALES INVOICE";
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
          { label: "SALES" },
          {
            label: isCreditNote ? "CREDIT NOTES" : "SALES INVOICES",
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
              [ BACK ]
            </Link>
            {!isCreditNote && canCredit && !isVoid ? (
              <Link
                className="btn"
                to="/sales/credit-notes/new"
                search={{ originalInvoiceId: invoice.id }}
              >
                [ CREDIT NOTE ]
              </Link>
            ) : null}
            {canWriteoffNow ? (
              <Button type="button" onClick={openWriteoff} data-testid="invoice-writeoff-open">
                [ WRITE OFF ]
              </Button>
            ) : null}
            {!isVoid ? (
              <Button
                type="button"
                disabled={pdfBusy}
                onClick={() => void handleInvoicePdf()}
              >
                {pdfBusy
                  ? "[ GENERATING ... ]"
                  : isCreditNote
                    ? "[ CREDIT NOTE PDF ]"
                    : "[ INVOICE PDF ]"}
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
                [ VOID ]
              </Button>
            ) : null}
          </>
        }
      />

      {pdfError ? (
        <div className="error-state" role="alert">
          [!] {pdfError}
        </div>
      ) : null}

      {isVoid ? (
        <div className="error-state" role="alert" data-testid="invoice-void-notice">
          [!] THIS DOCUMENT HAS BEEN VOIDED
          {invoice.voided_by ? ` BY ${invoice.voided_by}` : ""}
          {invoice.voided_at ? ` ON ${formatTimestamp(invoice.voided_at)}` : "."}
          {invoice.void_reason ? ` REASON: ${invoice.void_reason}` : ""} IT IS
          EXCLUDED FROM VAT AND AGING.
        </div>
      ) : null}

      {isCreditNote ? (
        <Panel aria-labelledby="credit-split-title">
          <PanelHead title="CREDIT APPLICATION" id="credit-split-title" meta="APPLIED FIRST" />
          <PanelBody>
            <dl>
              <div className="kv">
                <dt>APPLIED TO ORIGINAL INVOICE</dt>
                <dd data-testid="credit-note-applied-amount">
                  {formatMoneyGBP(invoice.applied_amount)}
                </dd>
              </div>
              <div className="kv">
                <dt>EXCESS TO CUSTOMER CREDIT</dt>
                <dd data-testid="credit-note-unapplied-amount">
                  {formatMoneyGBP(invoice.unapplied_amount)}
                </dd>
              </div>
              <div className="kv">
                <dt>CREDIT NOTE TOTAL</dt>
                <dd data-testid="credit-note-grand-total">
                  {formatMoneyGBP(invoice.grand_total)}
                </dd>
              </div>
            </dl>
            <p className="doc-summary-note">
              THE CREDIT REDUCES THE ORIGINAL INVOICE BALANCE FIRST. ANY EXCESS
              IS HELD AS UNAPPLIED CUSTOMER CREDIT ON THE ACCOUNT UNTIL IT IS
              APPLIED TO AN INVOICE.
            </p>
          </PanelBody>
        </Panel>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-meta-title">
            <PanelHead title="DOCUMENT" id="invoice-meta-title" meta={invoice.currency_code} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">CUSTOMER</span>
                <span className="doc-meta-value">{customerLabelText || "—"}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">SALES ORDER</span>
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
                <span className="doc-meta-label">SHIPMENTS</span>
                <span className="doc-meta-value" data-testid="invoice-shipments">
                  {invoice.shipment_ids.length === 0
                    ? "— NON-STOCK ONLY"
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
                          <span key={id}>{index > 0 ? " · " : ""}DISPATCHED</span>
                        );
                      })}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">AR CONTROL ACCOUNT</span>
                <span className="doc-meta-value" data-testid="invoice-ar-control">
                  {arControl
                    ? `${arControl.code} · ${arControl.name}`
                    : "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">DOCUMENT DATE (TAX POINT)</span>
                <span className="doc-meta-value">{invoice.document_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">ACCOUNTING DATE</span>
                <span className="doc-meta-value">{invoice.accounting_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">DUE DATE</span>
                <span className="doc-meta-value" data-testid="invoice-due-date">
                  {invoice.due_date}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">POSTING JOURNAL</span>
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
                      "POSTED"
                    )
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {isCreditNote ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">ORIGINAL INVOICE</span>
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
                  <span className="doc-meta-label">REVERSAL JOURNAL</span>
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
                      "POSTED"
                    )}
                  </span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="invoice-lines-title">
            <PanelHead
              title={isCreditNote ? "CREDIT NOTE LINES" : "INVOICE LINES"}
              id="invoice-lines-title"
              meta={`${String(invoice.lines.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={lineColumns}
              rows={invoice.lines}
              getRowKey={(row) => row.id}
              caption="Invoice lines with SKU, description, sales order line, shipment reference, quantities, price, discount, VAT and amounts."
              emptyTitle="NO LINES"
              emptyMessage="THIS DOCUMENT HAS NO LINES."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  QUANTITY IS THIS DOCUMENT ONLY; THE SALES ORDER LINE CARRIES
                  CUMULATIVE INVOICED QUANTITY.
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>LINE NET</dt>
                    <dd>{formatMoneyGBP(invoice.line_net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>LINE VAT</dt>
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
                    <dt>{isCreditNote ? "CREDIT TOTAL" : "GROSS TOTAL"}</dt>
                    <dd data-testid="invoice-grand-total">
                      {formatMoneyGBP(invoice.grand_total)}
                    </dd>
                  </div>
                  {!isCreditNote ? (
                    <div className="totals-row is-total">
                      <dt>OPEN BALANCE</dt>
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
              <PanelHead title="CHARGES" id="invoice-charges-title" meta="COPIED · WITH SOURCE" />
              <DataTable
                columns={chargeColumns}
                rows={invoice.charges}
                getRowKey={(row) => row.id}
                caption="Charges copied from the order once or from the shipment, with source, net, VAT and gross."
                emptyTitle="NO CHARGES"
                emptyMessage="NO CHARGES WERE COPIED ONTO THIS DOCUMENT."
              />
            </Panel>
          ) : null}

          {!isCreditNote ? (
            <Panel aria-labelledby="invoice-receipts-title">
              <PanelHead title="RECEIPTS RECEIVED" id="invoice-receipts-title" meta="ALLOCATIONS" />
              <PanelBody>
                {receiptAllocations.length === 0 ? (
                  <div className="empty-state">
                    <strong>NO RECEIPT ALLOCATIONS</strong>
                    NO CUSTOMER RECEIPT HAS BEEN ALLOCATED TO THIS INVOICE YET.
                  </div>
                ) : (
                  <DataTable
                    columns={[
                      {
                        key: "receipt",
                        header: "RECEIPT #",
                        render: (row) => (
                          <Link
                            className="row-link"
                            to="/sales/customer-receipts/$paymentId"
                            params={{ paymentId: row.paymentId }}
                          >
                            {row.documentNumber}
                          </Link>
                        ),
                      },
                      {
                        key: "source",
                        header: "SOURCE",
                        render: (row) =>
                          row.sourceType === "PARTY_CREDIT" ? "CUSTOMER CREDIT" : "CASH",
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
                    ]}
                    rows={receiptAllocations}
                    getRowKey={(row) => row.id}
                    caption="Customer receipt allocations against this invoice with source and amount."
                  />
                )}
                {appliedCreditNotes.length > 0 ? (
                  <p className="doc-summary-note" data-testid="invoice-applied-credits">
                    CREDIT APPLIED:{" "}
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
            <PanelHead title="WRITE-OFFS" id="invoice-writeoffs-title" meta="JOURNAL RECONCILED" />
            {writeOffsQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING WRITE-OFFS</strong>
              </div>
            ) : (
              <DataTable
                columns={[
                  {
                    key: "amount",
                    header: "AMOUNT",
                    numeric: true,
                    render: (row) => formatMoneyGBP(row.amount),
                  },
                  {
                    key: "reason",
                    header: "REASON",
                    render: (row) => `${row.reason_code} — ${row.reason_text}`,
                  },
                  {
                    key: "status",
                    header: "STATUS",
                    render: (row) => (
                      <StatusPill tone={row.status === "ACTIVE" ? "warning" : "danger"}>
                        {row.status}
                      </StatusPill>
                    ),
                  },
                  {
                    key: "journal",
                    header: "JOURNAL",
                    render: (row) => (
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: row.journal_entry_id }}
                      >
                        POSTED
                      </Link>
                    ),
                  },
                  {
                    key: "actions",
                    header: "ACTIONS",
                    render: (row) =>
                      canWriteoff && row.status === "ACTIVE" ? (
                        <button
                          type="button"
                          className="row-action"
                          aria-label={`Reverse write-off of ${formatMoneyGBP(row.amount)}`}
                          onClick={() => {
                            setReverseError(null);
                            setReverseTarget(row);
                          }}
                        >
                          [ REVERSE ]
                        </button>
                      ) : (
                        "—"
                      ),
                  },
                ]}
                rows={writeOffs}
                getRowKey={(row) => row.id}
                caption="Write-off allocations against this invoice with reason, status and journal."
                emptyTitle="NO WRITE-OFFS"
                emptyMessage="NO PART OF THIS INVOICE HAS BEEN WRITTEN OFF."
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

        <aside className="rail" aria-label="Invoice rail">
          <Panel aria-labelledby="invoice-rail-title">
            <PanelHead title="DOCUMENT" id="invoice-rail-title" meta="AR" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>{invoiceStatusLabel(invoice.status)}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{invoice.currency_code}</dd>
                </div>
                {!isCreditNote ? (
                  <div className="kv">
                    <dt>OPEN BALANCE</dt>
                    <dd data-testid="invoice-open-balance-rail">
                      {formatMoneyGBP(invoice.open_balance)}
                    </dd>
                  </div>
                ) : (
                  <>
                    <div className="kv">
                      <dt>APPLIED TO ORIGINAL</dt>
                      <dd>{formatMoneyGBP(invoice.applied_amount)}</dd>
                    </div>
                    <div className="kv">
                      <dt>TO CUSTOMER CREDIT</dt>
                      <dd>{formatMoneyGBP(invoice.unapplied_amount)}</dd>
                    </div>
                  </>
                )}
                <div className="kv">
                  <dt>AR CONTROL</dt>
                  <dd>{arControl ? `${arControl.code} · ${arControl.name}` : "—"}</dd>
                </div>
              </dl>
              <p className="checks-note">
                ISSUING POSTED DR AR / CR REVENUE AND VAT. THIS DOCUMENT NEVER
                POSTS COGS AGAIN.
              </p>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="invoice-audit-title">
            <PanelHead title="AUDIT TRAIL" id="invoice-audit-title" meta="EVENTS" />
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
                      {formatTimestamp(invoice.voided_at)} · {invoice.voided_by ?? "—"}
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

      <ConfirmDialog
        open={voidOpen}
        title="VOID SALES INVOICE"
        description={`${invoice.document_number} · ${formatMoneyGBP(invoice.grand_total)}. VOIDING POSTS A REVERSAL JOURNAL AND EXCLUDES THE DOCUMENT FROM VAT AND AGING. A LIVE ALLOCATION BLOCKS THE VOID.`}
        confirmLabel="[ VOID ]"
        busyLabel="[ VOIDING ... ]"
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
        title="REVERSE WRITE-OFF"
        description={
          reverseTarget
            ? `${formatMoneyGBP(reverseTarget.amount)} · ${reverseTarget.reason_code}. REVERSING POSTS A LINKED REVERSAL, REMOVES THE ALLOCATION AND REOPENS THE INVOICE.`
            : ""
        }
        confirmLabel="[ REVERSE ]"
        busyLabel="[ REVERSING ... ]"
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
            <span className="dialog-eyebrow">WRITE-OFF</span>
            <h2 id={woTitleId} className="dialog-title">
              WRITE OFF INVOICE BALANCE
            </h2>
            <p className="dialog-sub">
              {invoice.document_number} · OPEN {formatMoneyGBP(invoice.open_balance)}
            </p>
            <p className="dialog-sub">
              POSTS DR WRITE-OFF EXPENSE / CR AR. A FULL WRITE-OFF SETS
              WRITTEN OFF; A PARTIAL WRITE-OFF KEEPS THE INVOICE OPEN. NO VAT
              RELIEF IS CLAIMED.
            </p>
          </div>
          <IconButton
            label="Close write-off dialog"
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
              [!] {woError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={woAmountId}>AMOUNT *</label>
            <Input
              id={woAmountId}
              aria-label="Write-off amount"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={woAmount}
              autoComplete="off"
              disabled={woBusy}
              aria-invalid={woAmount.trim() !== "" && !woAmountValid ? true : undefined}
              onChange={(event) => setWoAmount(event.target.value)}
            />
            {woAmount.trim() !== "" && !woAmountValid ? (
              <p className="field-error">[ ! ] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS</p>
            ) : (
              <p className="field-hint">CANNOT EXCEED THE OPEN BALANCE</p>
            )}
          </div>
          <div className="field">
            <label htmlFor={woCodeId}>REASON CODE *</label>
            <Input
              id={woCodeId}
              aria-label="Write-off reason code"
              value={woCode}
              autoComplete="off"
              maxLength={50}
              disabled={woBusy}
              placeholder="E.G. BAD_DEBT"
              aria-invalid={woCode.trim() === "" ? true : undefined}
              onChange={(event) => setWoCode(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={woTextId}>REASON TEXT *</label>
            <Input
              id={woTextId}
              aria-label="Write-off reason text"
              value={woText}
              autoComplete="off"
              maxLength={500}
              disabled={woBusy}
              placeholder="WHY THIS BALANCE IS WRITTEN OFF"
              aria-invalid={woText.trim() === "" ? true : undefined}
              onChange={(event) => setWoText(event.target.value)}
            />
            {woCode.trim() === "" || woText.trim() === "" ? (
              <p className="field-error" data-testid="writeoff-reason-required">
                [!] REASON CODE AND REASON TEXT ARE BOTH REQUIRED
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
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            disabled={!woCanSubmit}
            data-testid="writeoff-submit"
            onClick={() => void handleWriteoffConfirm()}
          >
            {woBusy ? "[ POSTING ... ]" : "[ POST WRITE-OFF ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
