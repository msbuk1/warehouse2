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
import { journalQueryOptions } from "@/features/ledger/queries";
import { locationsQueryOptions } from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { purchaseInvoiceQueryOptions, purchaseInvoicesQueryOptions } from "./invoice-queries";
import {
  paymentStatusLabel,
  paymentStatusTone,
} from "./payment-constants";
import type {
  DebitNoteLineOut,
  PurchaseReturnLineOut,
} from "./purchase-return-api";
import {
  purchaseReturnQueryOptions,
  reversePurchaseReturnAndInvalidate,
} from "./purchase-return-queries";
import {
  goodsReceiptQueryOptions,
  goodsReceiptsQueryOptions,
} from "./receiving-queries";

export interface PurchaseReturnDetailPageProps {
  purchaseReturnId: string;
  canReverse: boolean;
}

/**
 * Posted purchase return (feature 12): lines with their original GRN /
 * invoice references, stock OUT proof, the linked debit note (AP/VAT
 * reduction with the PPV difference) and journal numbers resolved —
 * never raw GUIDs. Corrections use REVERSE (optional reason audited).
 */
export function PurchaseReturnDetailPage({
  purchaseReturnId,
  canReverse,
}: PurchaseReturnDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const titleId = useId();
  const reasonId = useId();

  const detailQuery = useQuery(purchaseReturnQueryOptions(purchaseReturnId));
  const ret = detailQuery.data?.data ?? null;

  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const invoiceQuery = useQuery({
    ...purchaseInvoiceQueryOptions(ret?.purchase_invoice_id ?? ""),
    enabled: Boolean(ret?.purchase_invoice_id),
    retry: false,
  });
  const invoice = invoiceQuery.data?.data ?? null;
  const invoicesQuery = useQuery({
    ...purchaseInvoicesQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const invoiceById = useMemo(
    () => new Map((invoicesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [invoicesQuery.data?.data],
  );

  // GRN document numbers for the source receipt lines (via the PO's GRNs).
  const receiptsQuery = useQuery({
    ...goodsReceiptsQueryOptions({
      purchaseOrderId: ret?.purchase_order_id || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(ret?.purchase_order_id),
    retry: false,
  });
  const postedReceiptIds = useMemo(
    () =>
      (receiptsQuery.data?.data ?? [])
        .filter((row) => row.status === 30)
        .map((row) => row.id),
    [receiptsQuery.data?.data],
  );
  const receiptDetailQueries = useQueries({
    queries: postedReceiptIds.map((id) => goodsReceiptQueryOptions(id)),
  });
  const grnNumberByLineId = useMemo(() => {
    const map = new Map<string, { number: string; receiptId: string }>();
    for (const query of receiptDetailQueries) {
      const receipt = query.data?.data;
      if (!receipt) continue;
      for (const line of receipt.lines) {
        map.set(line.id, {
          number: receipt.document_number,
          receiptId: receipt.id,
        });
      }
    }
    return map;
  }, [receiptDetailQueries]);

  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () => new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  const journalQuery = useQuery({
    ...journalQueryOptions(ret?.journal_entry_id ?? ""),
    retry: false,
  });
  const journal = journalQuery.data ?? null;
  const reversalJournalQuery = useQuery({
    ...journalQueryOptions(ret?.reversal_journal_entry_id ?? ""),
    retry: false,
  });
  const reversalJournal = reversalJournalQuery.data ?? null;

  const handleReverseConfirm = async () => {
    setReverseBusy(true);
    setReverseError(null);
    try {
      const reason = reverseReason.trim();
      await reversePurchaseReturnAndInvalidate(queryClient, purchaseReturnId, {
        ...(reason ? { reason } : {}),
      });
      setReverseOpen(false);
      setReverseReason("");
      showToast("PURCHASE RETURN REVERSED.");
    } catch (error) {
      setReverseError(
        apiErrorMessage(error, "THE PURCHASE RETURN COULD NOT BE REVERSED."),
      );
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="PURCHASE RETURN"
          subtitle="LOADING PURCHASE RETURN"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE RETURNS", to: "/purchasing/purchase-returns" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PURCHASE RETURN</strong>
          READING THE RETURN.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !ret) {
    return (
      <>
        <PageHeader
          title="PURCHASE RETURN"
          subtitle="THE PURCHASE RETURN COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE RETURNS", to: "/purchasing/purchase-returns" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="return-load-error-title">
          <PanelHead title="PURCHASE RETURN" id="return-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE PURCHASE RETURN COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/purchase-returns">
                [ BACK TO PURCHASE RETURNS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const supplier = supplierById.get(ret.supplier_id);
  const sourceInvoice = invoice ?? invoiceById.get(ret.purchase_invoice_id);
  const isReversed = ret.status === "REVERSED";
  const debitNote = ret.debit_note;

  const lineColumns: DataTableColumn<PurchaseReturnLineOut>[] = [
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
            {row.lot_number ? ` · LOT ${row.lot_number}` : ""}
            {row.serial_number ? ` · SER ${row.serial_number}` : ""}
          </span>
        </>
      ),
    },
    {
      key: "sourceGrn",
      header: "SOURCE GRN",
      render: (row) => {
        const source = grnNumberByLineId.get(row.goods_receipt_line_id);
        return source ? (
          <Link
            className="row-link"
            to="/purchasing/goods-receipts/$goodsReceiptId"
            params={{ goodsReceiptId: source.receiptId }}
          >
            {source.number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "quantity",
      header: "RETURN QTY",
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "invoiceCost",
      header: "INVOICE COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.invoice_unit_cost),
    },
    {
      key: "receiptCost",
      header: "RECEIPT COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.receipt_unit_cost),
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
      key: "location",
      header: "FROM LOCATION",
      render: (row) => {
        if (!row.location_id) return "—";
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : "—";
      },
    },
  ];

  const debitLineColumns: DataTableColumn<DebitNoteLineOut>[] = [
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
      key: "inventory",
      header: "INVENTORY",
      numeric: true,
      render: (row) => formatMoneyGBP(row.inventory_amount),
    },
    {
      key: "ppv",
      header: "PPV",
      numeric: true,
      render: (row) => formatMoneyGBP(row.price_variance_amount),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={ret.document_number}
        subtitle={[
          "PURCHASE RETURN",
          paymentStatusLabel(ret.status),
          debitNote ? debitNote.document_number : "—",
          sourceInvoice ? sourceInvoice.document_number : "—",
        ].join(" · ")}
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "PURCHASE RETURNS", to: "/purchasing/purchase-returns" },
          { label: ret.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={paymentStatusTone(ret.status)}>
                {paymentStatusLabel(ret.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/purchasing/purchase-returns">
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
        <div className="error-state" role="alert" data-testid="return-reversed-notice">
          [!] THIS PURCHASE RETURN HAS BEEN REVERSED
          {ret.reversed_by ? ` BY ${ret.reversed_by}` : ""}
          {ret.reversed_at ? ` ON ${formatTimestamp(ret.reversed_at)}` : "."}
          {" "}STOCK IS BACK IN, AP/VAT ARE RESTORED AND THE DEBIT NOTE IS
          REVERSED.
          {ret.reversal_reason ? ` REASON: ${ret.reversal_reason}` : ""}
        </div>
      ) : null}
      {ret.is_late ? (
        <div className="error-state" role="alert" data-testid="return-late-notice">
          [!] LATE RETURN — DOCUMENT DATE {ret.document_date} IS PRESERVED;
          POSTED IN ACCOUNTING PERIOD {ret.accounting_date}.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="return-detail-lines-title">
            <PanelHead
              title="RETURN LINES"
              id="return-detail-lines-title"
              meta={`${String(ret.lines.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={lineColumns}
              rows={ret.lines}
              getRowKey={(row) => row.id}
              caption="Returned lines with quantities, invoice and receipt costs, VAT and the stock-out location."
              emptyTitle="NO RETURN LINES"
              emptyMessage="THIS RETURN HAS NO LINES."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  STOCK LEFT THE WAREHOUSE AT RECEIPT COST; THE INVOICE COST
                  DIFFERENCE POSTED TO PURCHASE PRICE VARIANCE.
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>NET</dt>
                    <dd>{formatMoneyGBP(ret.net_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>VAT</dt>
                    <dd>{formatMoneyGBP(ret.vat_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>INVENTORY</dt>
                    <dd>{formatMoneyGBP(ret.inventory_total)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>PPV</dt>
                    <dd data-testid="return-ppv-total">{formatMoneyGBP(ret.ppv_total)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>DEBIT TOTAL</dt>
                    <dd data-testid="return-grand-total">
                      {formatMoneyGBP(ret.grand_total)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {debitNote ? (
            <Panel aria-labelledby="return-detail-debit-title">
              <PanelHead
                title={`DEBIT NOTE ${debitNote.document_number}`}
                id="return-detail-debit-title"
                meta={paymentStatusLabel(debitNote.status)}
              />
              <DataTable
                columns={debitLineColumns}
                rows={debitNote.lines}
                getRowKey={(row) => row.id}
                caption="Debit-note lines with net, VAT, gross, inventory and price-variance amounts."
                emptyTitle="NO DEBIT NOTE LINES"
                emptyMessage="THIS DEBIT NOTE HAS NO LINES."
              />
              <PanelBody>
                <p className="doc-summary-note" data-testid="return-debit-note-summary">
                  DEBIT NOTE {debitNote.document_number}: NET{" "}
                  {formatMoneyGBP(debitNote.net_total)} · VAT{" "}
                  {formatMoneyGBP(debitNote.vat_total)} · GROSS{" "}
                  {formatMoneyGBP(debitNote.grand_total)}
                  {debitNote.is_late ? " · [!] LATE" : ""}
                  {debitNote.journal_entry_id
                    ? ` · JOURNAL ${journal?.journal_number ?? "POSTED"}`
                    : ""}
                </p>
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Purchase return rail">
          <Panel aria-labelledby="return-detail-meta-title">
            <PanelHead title="RETURN" id="return-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>SUPPLIER</dt>
                  <dd>{supplier ? `${supplier.code} · ${supplier.name}` : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>PURCHASE INVOICE</dt>
                  <dd>
                    {sourceInvoice ? (
                      <Link
                        className="row-link"
                        to="/purchasing/purchase-invoices/$purchaseInvoiceId"
                        params={{ purchaseInvoiceId: ret.purchase_invoice_id }}
                      >
                        {sourceInvoice.document_number}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div className="kv">
                  <dt>SUPPLIER REF</dt>
                  <dd>{sourceInvoice?.invoice_reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>DEBIT NOTE</dt>
                  <dd data-testid="return-debit-note-number">
                    {debitNote ? debitNote.document_number : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>REFERENCE</dt>
                  <dd>{ret.reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>DOCUMENT DATE</dt>
                  <dd>{ret.document_date}</dd>
                </div>
                <div className="kv">
                  <dt>ACCOUNTING DATE</dt>
                  <dd>
                    {ret.accounting_date}
                    {ret.is_late ? <span className="cell-sub"> [!] LATE</span> : null}
                  </dd>
                </div>
                <div className="kv">
                  <dt>LATE</dt>
                  <dd>{ret.is_late ? "[ LATE ]" : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{ret.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>{paymentStatusLabel(ret.status)}</dd>
                </div>
                <div className="kv">
                  <dt>STOCK OUT</dt>
                  <dd>{ret.stock_document_id ? "POSTED" : "—"}</dd>
                </div>
                <div className="kv">
                  <dt>JOURNAL</dt>
                  <dd>
                    {ret.journal_entry_id
                      ? (journal?.journal_number ?? "POSTED")
                      : "—"}
                  </dd>
                </div>
                {ret.reversal_journal_entry_id ? (
                  <div className="kv">
                    <dt>REVERSAL JOURNAL</dt>
                    <dd>{reversalJournal?.journal_number ?? "POSTED"}</dd>
                  </div>
                ) : null}
                {ret.reversal_stock_document_id ? (
                  <div className="kv">
                    <dt>REVERSAL STOCK IN</dt>
                    <dd>POSTED</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="return-detail-audit-title">
            <PanelHead title="AUDIT TRAIL" id="return-detail-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(ret.created_at)} · {ret.created_by}
                  </dd>
                </div>
                {isReversed ? (
                  <div className="kv">
                    <dt>REVERSED</dt>
                    <dd>
                      {formatTimestamp(ret.reversed_at)} · {ret.reversed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UPDATED</dt>
                  <dd>{formatTimestamp(ret.updated_at)}</dd>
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
              REVERSE PURCHASE RETURN
            </h2>
            <p className="dialog-sub">
              {ret.document_number}
              {debitNote ? ` · DEBIT NOTE ${debitNote.document_number}` : ""}
            </p>
            <p className="dialog-sub">
              STOCK GOES BACK IN, THE DEBIT-NOTE JOURNAL IS REVERSED AND
              AP/VAT ARE RESTORED. THIS CANNOT BE UNDONE HERE.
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
              placeholder="E.G. GOODS KEPT AFTER ALL"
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
            {reverseBusy ? "[ REVERSING ... ]" : "[ REVERSE RETURN ]"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
