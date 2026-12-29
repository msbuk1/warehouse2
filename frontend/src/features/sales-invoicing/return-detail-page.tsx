import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { locationsQueryOptions, productsQueryOptions } from "@/features/master-data/queries";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import { t, tx } from "@/lib/labels";
import type { SalesReturnLineOut } from "./api";
import { dispositionLabel, returnStatusLabel, returnStatusTone } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  issueReturnCreditAndInvalidate,
  recordReturnReceiptAndInvalidate,
  salesInvoiceQueryOptions,
  salesReturnQueryOptions,
} from "./queries";

export interface ReturnDetailPageProps {
  salesReturnId: string;
  canProcess: boolean;
}

interface ReceiptDraft {
  locationId: string;
  lotNumber: string;
  serialNumber: string;
}

/**
 * One RMA (feature 17): completeness is derived server-side and
 * shown as two explicit states — stock recorded ✓ / pending and
 * credit issued ✓ / pending. The two commands are separate:
 * Record receipt posts the Stock IN for RESTOCK/QUARANTINE
 * lines (location required; lot/serial required for tracked
 * products unless already recorded on the line), and
 * Issue credit note creates the linked credit note.
 */
export function ReturnDetailPage({ salesReturnId, canProcess }: ReturnDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const detailQuery = useQuery(salesReturnQueryOptions(salesReturnId));
  const salesReturn = detailQuery.data?.data ?? null;

  const soQuery = useQuery({
    ...salesOrderQueryOptions(salesReturn?.sales_order_id ?? ""),
    retry: false,
  });
  const invoiceQuery = useQuery({
    ...salesInvoiceQueryOptions(salesReturn?.sales_invoice_id ?? ""),
    retry: false,
  });
  const creditNoteQuery = useQuery({
    ...salesInvoiceQueryOptions(salesReturn?.credit_note_id ?? ""),
    retry: false,
  });

  const locationsQuery = useQuery({
    ...locationsQueryOptions({
      warehouseId: salesReturn?.warehouse_id ?? undefined,
      isActive: true,
      pageSize: 100,
    }),
    enabled: Boolean(salesReturn?.warehouse_id),
    retry: false,
  });
  const locations = locationsQuery.data?.data ?? [];

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );

  const receivableLines = useMemo(
    () =>
      (salesReturn?.lines ?? []).filter(
        (line) =>
          line.is_stocked &&
          (line.disposition === "RESTOCK" || line.disposition === "QUARANTINE"),
      ),
    [salesReturn?.lines],
  );

  const [receiptDrafts, setReceiptDrafts] = useState<Record<string, ReceiptDraft>>({});
  const [receiptDate, setReceiptDate] = useState(() => todayISODate());
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [creditOpen, setCreditOpen] = useState(false);
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditError, setCreditError] = useState<string | null>(null);
  const [creditDate, setCreditDate] = useState(() => todayISODate());

  if (salesReturn && initializedFor !== salesReturn.id) {
    setInitializedFor(salesReturn.id);
    const seeded: Record<string, ReceiptDraft> = {};
    for (const line of receivableLines) {
      seeded[line.id] = {
        locationId: line.location_id ?? "",
        lotNumber: line.lot_number ?? "",
        serialNumber: line.serial_number ?? "",
      };
    }
    setReceiptDrafts(seeded);
  }

  // Default the location picker to the first warehouse location
  // once locations arrive (locations are warehouse-scoped).
  if (
    salesReturn &&
    locations.length > 0 &&
    receivableLines.length > 0 &&
    receivableLines.every(
      (line) => !(receiptDrafts[line.id]?.locationId ?? line.location_id),
    ) &&
    initializedFor === salesReturn.id
  ) {
    const first = locations[0];
    if (first) {
      setReceiptDrafts((current) => {
        const next = { ...current };
        for (const line of receivableLines) {
          if (!next[line.id]?.locationId && !line.location_id) {
            next[line.id] = {
              locationId: first.id,
              lotNumber: next[line.id]?.lotNumber ?? line.lot_number ?? "",
              serialNumber: next[line.id]?.serialNumber ?? line.serial_number ?? "",
            };
          }
        }
        return next;
      });
    }
  }

  const receiptLineError = (line: SalesReturnLineOut): string | null => {
    const draft = receiptDrafts[line.id];
    if (!draft?.locationId) return t("sales-invoicing.location-is-required", "Location is required");
    const product = productById.get(line.product_id);
    const tracked = Boolean(product?.lot_tracked || product?.serial_tracked);
    const hasLot = Boolean(draft.lotNumber.trim() || line.lot_number);
    const hasSerial = Boolean(draft.serialNumber.trim() || line.serial_number);
    if (tracked && !hasLot && !hasSerial) {
      return t(
        "sales-invoicing.tracked-item-lot-or-serial-is-required",
        "Tracked item: lot or serial is required",
      );
    }
    return null;
  };
  const receiptValid =
    receivableLines.length > 0 &&
    receivableLines.every((line) => receiptLineError(line) === null) &&
    /^\d{4}-\d{2}-\d{2}$/.test(receiptDate);

  const handleRecordReceipt = async () => {
    if (!salesReturn || !receiptValid || receiptBusy) return;
    setReceiptBusy(true);
    setReceiptError(null);
    try {
      await recordReturnReceiptAndInvalidate(queryClient, salesReturn.id, {
        document_date: receiptDate,
        lines: receivableLines.map((line) => {
          const draft = receiptDrafts[line.id]!;
          return {
            sales_return_line_id: line.id,
            location_id: draft.locationId,
            lot_number: draft.lotNumber.trim() || null,
            serial_number: draft.serialNumber.trim() || null,
          };
        }),
      });
      showToast(t("sales-invoicing.return-stock-receipt-recorded", "Return stock receipt recorded."));
    } catch (error) {
      setReceiptError(apiErrorMessage(error, t(
        "sales-invoicing.the-return-receipt-could-not-be-recorded",
        "The return receipt could not be recorded.",
      )));
    } finally {
      setReceiptBusy(false);
    }
  };

  const handleIssueCredit = async () => {
    if (!salesReturn || creditBusy) return;
    setCreditBusy(true);
    setCreditError(null);
    try {
      await issueReturnCreditAndInvalidate(queryClient, salesReturn.id, creditDate);
      setCreditOpen(false);
      showToast(t("sales-invoicing.return-credit-note-issued", "Return credit note issued."));
    } catch (error) {
      setCreditError(apiErrorMessage(error, t(
        "sales-invoicing.the-return-credit-note-could-not-be",
        "The return credit note could not be issued.",
      )));
    } finally {
      setCreditBusy(false);
    }
  };

  if (detailQuery.isPending && !salesReturn) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.sales-return", "Sales return")}
          subtitle={t("sales-invoicing.loading-sales-return", "Loading sales return")}
          breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.sales-returns", "Sales returns"), to: "/sales/sales-returns" }, { label: t("sales-invoicing.rma-2", "RMA") }]}
        />
        <div className="empty-state">
          <strong>{t("sales-invoicing.loading-sales-return", "Loading sales return")}</strong>
          {t("sales-invoicing.reading-the-rma", "Reading the RMA.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !salesReturn) {
    return (
      <>
        <PageHeader
          title={t("sales-invoicing.sales-return", "Sales return")}
          subtitle={t(
            "sales-invoicing.the-sales-return-could-not-be-loaded",
            "The sales return could not be loaded",
          )}
          breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.sales-returns", "Sales returns"), to: "/sales/sales-returns" }, { label: t("sales-invoicing.rma-2", "RMA") }]}
        />
        <Panel aria-labelledby="return-load-error-title">
          <PanelHead title={t("sales-invoicing.sales-return", "Sales return")} id="return-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, t(
                "sales-invoicing.the-sales-return-could-not-be-loaded-2",
                "The sales return could not be loaded.",
              ))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-returns">
                {t("sales-invoicing.back-to-sales-returns", "Back to sales returns")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const stockDone = !salesReturn.requires_stock_receipt || Boolean(salesReturn.stock_document_id);
  const creditDone = Boolean(salesReturn.credit_note_id);
  const soNumber = soQuery.data?.data.document_number ?? null;
  const creditNumber = creditNoteQuery.data?.data.document_number ?? null;

  const lineColumns: DataTableColumn<SalesReturnLineOut>[] = [
    {
      key: "line",
      header: t("common.line", "Line"),
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) =>
        row.is_stocked ? t(
          "sales-invoicing.stocked-disposition",
          "Stocked · {disposition}",
          { disposition: dispositionLabel(row.disposition) },
        ) : t("sales-invoicing.non-stocked-rma-credit-only", "Non-stocked · RMA credit only"),
    },
    {
      key: "quantity",
      header: t("common.qty", "Qty"),
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "lotSerial",
      header: t("common.lot-serial", "Lot / serial"),
      render: (row) =>
        row.serial_number ?? row.lot_number ?? row.untraceable_reason ?? "—",
    },
    {
      key: "unitCost",
      header: t("common.unit-cost", "Unit cost"),
      numeric: true,
      render: (row) => (row.unit_cost ? formatMoneyGBP(row.unit_cost) : "—"),
    },
    {
      key: "credited",
      header: t("sales-invoicing.credited", "Credited"),
      numeric: true,
      render: (row) => formatQuantity(row.credited_quantity),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={salesReturn.document_number}
        subtitle={[
          t("sales-invoicing.sales-return", "Sales return"),
          returnStatusLabel(salesReturn.status),
          t("sales-invoicing.rma-number", "RMA {reference}", { reference: salesReturn.rma_reference }),
          soNumber ?? undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("sales-invoicing.sales-returns", "Sales returns"), to: "/sales/sales-returns" },
          { label: salesReturn.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={returnStatusTone(salesReturn.status)} done={salesReturn.is_complete}>
                {returnStatusLabel(salesReturn.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/sales/sales-returns">
              {t("common.back", "Back")}
            </Link>
          </>
        }
      />

      <Panel aria-labelledby="return-completeness-title">
        <PanelHead title={t("sales-invoicing.completion", "Completion")} id="return-completeness-title" meta={t("sales-invoicing.two-parts", "Two parts")} />
        <PanelBody>
          <dl>
            <div className="kv">
              <dt>{t("sales-invoicing.stock-receipt", "Stock receipt")}</dt>
              <dd data-testid="return-stock-state">
                {salesReturn.requires_stock_receipt ? (
                  salesReturn.stock_document_id ? (
                    <span>{t("sales-invoicing.recorded", "Recorded ✓")}</span>
                  ) : (
                    <span>{t("sales-invoicing.pending", "Pending …")}</span>
                  )
                ) : (
                  <span>{t("sales-invoicing.not-required", "Not required ✓")}</span>
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales-invoicing.credit-note-2", "Credit note")}</dt>
              <dd data-testid="return-credit-state">
                {salesReturn.credit_note_id ? (
                  creditNumber ? (
                    <span>
                      {tx("sales-invoicing.issued-credit-number", "Issued ✓ · {creditNumber}", { creditNumber: <Link
                        className="row-link"
                        to="/sales/sales-invoices/$salesInvoiceId"
                        params={{ salesInvoiceId: salesReturn.credit_note_id }}
                      >
                        {creditNumber}
                      </Link> })}
                    </span>
                  ) : (
                    <span>{t("sales-invoicing.issued-2", "Issued ✓")}</span>
                  )
                ) : (
                  <span>{t("sales-invoicing.pending", "Pending …")}</span>
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales-invoicing.complete", "Complete")}</dt>
              <dd data-testid="return-complete-state">
                {salesReturn.is_complete ? t("sales-invoicing.complete-2", "Complete ✓") : t("sales-invoicing.not-complete", "Not complete …")}
              </dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            {t(
              "sales-invoicing.stock-and-credit-are-recorded-separately-neither",
              "Stock and credit are recorded separately; neither alone completes the return.",
            )}
          </p>
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="return-detail-meta-title">
            <PanelHead title={t("sales-invoicing.rma-detail", "RMA detail")} id="return-detail-meta-title" meta={salesReturn.reason_code} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.rma-reference", "RMA reference")}</span>
                <span className="doc-meta-value">{salesReturn.rma_reference}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.reason-code-2", "Reason code")}</span>
                <span className="doc-meta-value">{salesReturn.reason_code}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.sales-order", "Sales order")}</span>
                <span className="doc-meta-value">
                  {soNumber ? (
                    <Link
                      className="row-link"
                      to="/sales/sales-orders/$salesOrderId"
                      params={{ salesOrderId: salesReturn.sales_order_id }}
                    >
                      {soNumber}
                    </Link>
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("sales-invoicing.original-invoice", "Original invoice")}</span>
                <span className="doc-meta-value">
                  {salesReturn.sales_invoice_id && invoiceQuery.data?.data ? (
                    <Link
                      className="row-link"
                      to="/sales/sales-invoices/$salesInvoiceId"
                      params={{ salesInvoiceId: salesReturn.sales_invoice_id }}
                    >
                      {invoiceQuery.data.data.document_number}
                    </Link>
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {salesReturn.reason_text ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("sales-invoicing.reason-text-2", "Reason text")}</span>
                  <span className="doc-meta-value">{salesReturn.reason_text}</span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="return-lines-title">
            <PanelHead
              title={t("sales-invoicing.return-lines", "Return lines")}
              id="return-lines-title"
              meta={t(
                "common.count-lines",
                "{count} lines",
                { count: String(salesReturn.lines.length).padStart(2, "0") },
              )}
            />
            <DataTable
              columns={lineColumns}
              rows={salesReturn.lines}
              getRowKey={(row) => row.id}
              caption={t(
                "sales-invoicing.return-lines-with-sku-stocked-or-non",
                "Return lines with SKU, stocked or non-stocked type and disposition, quantity, lot or serial, unit cost and credited quantity.",
              )}
              emptyTitle={t("common.no-lines", "No lines")}
              emptyMessage={t("sales-invoicing.this-rma-has-no-lines", "This RMA has no lines.")}
            />
          </Panel>

          {canProcess && salesReturn.requires_stock_receipt && !salesReturn.stock_document_id ? (
            <Panel aria-labelledby="return-record-receipt-title">
              <PanelHead title={t("sales-invoicing.record-stock-receipt", "Record stock receipt")} id="return-record-receipt-title" meta={t("sales-invoicing.stock-in", "Stock in")} />
              <PanelBody>
                {receiptError ? (
                  <div className="error-state" role="alert" data-testid="return-receipt-error">
                    {receiptError}
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="return-receipt-date">{t("common.document-date", "Document date")}</label>
                  <Input
                    id="return-receipt-date"
                    aria-label={t("sales-invoicing.return-receipt-document-date", "Return receipt document date")}
                    type="date"
                    value={receiptDate}
                    disabled={receiptBusy}
                    onChange={(event) => setReceiptDate(event.target.value)}
                  />
                </div>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table">
                    <caption className="sr-only">
                      {t(
                        "sales-invoicing.stock-receipt-lines-with-location-lot-number",
                        "Stock receipt lines with location, lot number and serial number per receivable return line.",
                      )}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("common.sku", "SKU")}</th>
                        <th scope="col">{t("sales-invoicing.location", "Location *")}</th>
                        <th scope="col">{t("common.lot-number", "Lot number")}</th>
                        <th scope="col">{t("common.serial-number", "Serial number")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {receivableLines.map((line, index) => {
                        const draft = receiptDrafts[line.id] ?? {
                          locationId: line.location_id ?? "",
                          lotNumber: line.lot_number ?? "",
                          serialNumber: line.serial_number ?? "",
                        };
                        const error = receiptLineError(line);
                        return (
                          <tr key={line.id} data-testid={`return-receipt-line-${index}`}>
                            <td className="col-sku">
                              <span className="sku">{line.product_sku}</span>
                              <span className="cell-sub">
                                {" "}
                                · {formatQuantity(line.quantity)} ·{" "}
                                {dispositionLabel(line.disposition)}
                              </span>
                            </td>
                            <td>
                              <Select
                                id={`return-receipt-${index}-location`}
                                aria-label={t(
                                  "sales-invoicing.receipt-location-for-product-sku",
                                  "Receipt location for {productSku}",
                                  { productSku: line.product_sku },
                                )}
                                value={draft.locationId}
                                disabled={receiptBusy}
                                aria-invalid={error ? true : undefined}
                                onChange={(event) =>
                                  setReceiptDrafts((current) => ({
                                    ...current,
                                    [line.id]: { ...draft, locationId: event.target.value },
                                  }))
                                }
                              >
                                <option value="">
                                  {locationsQuery.isPending ? t("sales-invoicing.loading-locations", "Loading locations") : t("common.select-location", "Select location")}
                                </option>
                                {locations.map((location) => (
                                  <option key={location.id} value={location.id}>
                                    {location.code} · {location.name}
                                  </option>
                                ))}
                              </Select>
                              {error ? (
                                <p className="field-error" data-testid={`return-receipt-line-error-${index}`}>
                                  {error}
                                </p>
                              ) : null}
                            </td>
                            <td>
                              <Input
                                id={`return-receipt-${index}-lot`}
                                aria-label={t(
                                  "sales-invoicing.receipt-lot-number-for-product-sku",
                                  "Receipt lot number for {productSku}",
                                  { productSku: line.product_sku },
                                )}
                                autoComplete="off"
                                maxLength={100}
                                value={draft.lotNumber}
                                disabled={receiptBusy}
                                onChange={(event) =>
                                  setReceiptDrafts((current) => ({
                                    ...current,
                                    [line.id]: { ...draft, lotNumber: event.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td>
                              <Input
                                id={`return-receipt-${index}-serial`}
                                aria-label={t(
                                  "sales-invoicing.receipt-serial-number-for-product-sku",
                                  "Receipt serial number for {productSku}",
                                  { productSku: line.product_sku },
                                )}
                                autoComplete="off"
                                maxLength={100}
                                value={draft.serialNumber}
                                disabled={receiptBusy}
                                onChange={(event) =>
                                  setReceiptDrafts((current) => ({
                                    ...current,
                                    [line.id]: { ...draft, serialNumber: event.target.value },
                                  }))
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="form-actions">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!receiptValid || receiptBusy}
                    data-testid="return-record-receipt-submit"
                    onClick={() => void handleRecordReceipt()}
                  >
                    {receiptBusy ? t("common.action-recording", "Recording…") : t("sales-invoicing.record-receipt", "Record receipt")}
                  </Button>
                </div>
              </PanelBody>
            </Panel>
          ) : null}

          {canProcess && !salesReturn.credit_note_id ? (
            <Panel aria-labelledby="return-issue-credit-title">
              <PanelHead title={t("sales-invoicing.issue-credit-note", "Issue credit note")} id="return-issue-credit-title" meta={t("sales-invoicing.financial-side", "Financial side")} />
              <PanelBody>
                <div className="field">
                  <label htmlFor="return-credit-date">{t("common.document-date", "Document date")}</label>
                  <Input
                    id="return-credit-date"
                    aria-label={t("sales-invoicing.return-credit-document-date", "Return credit document date")}
                    type="date"
                    value={creditDate}
                    onChange={(event) => setCreditDate(event.target.value)}
                  />
                  <p className="field-hint">
                    {t(
                      "sales-invoicing.issues-the-linked-credit-note-for-the",
                      "Issues the linked credit note for the return lines.",
                    )}
                  </p>
                </div>
                <div className="form-actions">
                  <Button
                    type="button"
                    variant="primary"
                    data-testid="return-issue-credit-open"
                    onClick={() => {
                      setCreditError(null);
                      setCreditOpen(true);
                    }}
                  >
                    {t("sales-invoicing.issue-credit-note", "Issue credit note")}
                  </Button>
                </div>
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("sales-invoicing.return-rail", "Return rail")}>
          <Panel aria-labelledby="return-rail-title">
            <PanelHead title={t("sales-invoicing.rma-2", "RMA")} id="return-rail-title" meta="O2C" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>{returnStatusLabel(salesReturn.status)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("sales-invoicing.stock", "Stock")}</dt>
                  <dd>{stockDone ? t("sales-invoicing.recorded", "Recorded ✓") : t("sales-invoicing.pending", "Pending …")}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.credit", "Credit")}</dt>
                  <dd>{creditDone ? t("sales-invoicing.issued-2", "Issued ✓") : t("sales-invoicing.pending", "Pending …")}</dd>
                </div>
                {salesReturn.stock_journal_entry_id ? (
                  <div className="kv">
                    <dt>{t("sales-invoicing.stock-journal", "Stock journal")}</dt>
                    <dd>{t("common.posted", "Posted")}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="return-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="return-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(salesReturn.created_at)} · {salesReturn.created_by}
                  </dd>
                </div>
                {salesReturn.received_at ? (
                  <div className="kv">
                    <dt>{t("common.received", "Received")}</dt>
                    <dd>
                      {formatTimestamp(salesReturn.received_at)} · {salesReturn.received_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                {salesReturn.credited_at ? (
                  <div className="kv">
                    <dt>{t("sales-invoicing.credited", "Credited")}</dt>
                    <dd>
                      {formatTimestamp(salesReturn.credited_at)} · {salesReturn.credited_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
                  <dd>{formatTimestamp(salesReturn.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={creditOpen}
        title={t("sales-invoicing.issue-return-credit-note", "Issue return credit note")}
        description={t(
          "sales-invoicing.document-number-issue-the-linked-credit-note-on",
          "{documentNumber}: issue the linked credit note on {creditDate}? The credit applies to the original invoice first; any excess becomes customer credit.",
          { documentNumber: salesReturn.document_number, creditDate },
        )}
        confirmLabel={t("sales-invoicing.issue-credit-note", "Issue credit note")}
        busyLabel={t("sales-invoicing.action-issuing", "Issuing…")}
        busy={creditBusy}
        error={creditError}
        onConfirm={() => void handleIssueCredit()}
        onClose={() => {
          if (!creditBusy) {
            setCreditOpen(false);
            setCreditError(null);
          }
        }}
      />
    </>
  );
}
