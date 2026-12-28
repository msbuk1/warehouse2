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
    if (!draft?.locationId) return "Location is required";
    const product = productById.get(line.product_id);
    const tracked = Boolean(product?.lot_tracked || product?.serial_tracked);
    const hasLot = Boolean(draft.lotNumber.trim() || line.lot_number);
    const hasSerial = Boolean(draft.serialNumber.trim() || line.serial_number);
    if (tracked && !hasLot && !hasSerial) {
      return "Tracked item: lot or serial is required";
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
      showToast("Return stock receipt recorded.");
    } catch (error) {
      setReceiptError(apiErrorMessage(error, "The return receipt could not be recorded."));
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
      showToast("Return credit note issued.");
    } catch (error) {
      setCreditError(apiErrorMessage(error, "The return credit note could not be issued."));
    } finally {
      setCreditBusy(false);
    }
  };

  if (detailQuery.isPending && !salesReturn) {
    return (
      <>
        <PageHeader
          title="Sales return"
          subtitle="Loading sales return"
          breadcrumbs={[{ label: "Sales" }, { label: "Sales returns", to: "/sales/sales-returns" }, { label: "RMA" }]}
        />
        <div className="empty-state">
          <strong>Loading sales return</strong>
          Reading the RMA.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !salesReturn) {
    return (
      <>
        <PageHeader
          title="Sales return"
          subtitle="The sales return could not be loaded"
          breadcrumbs={[{ label: "Sales" }, { label: "Sales returns", to: "/sales/sales-returns" }, { label: "RMA" }]}
        />
        <Panel aria-labelledby="return-load-error-title">
          <PanelHead title="Sales return" id="return-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, "The sales return could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>Retry</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-returns">
                Back to sales returns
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
      header: "Line",
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "type",
      header: "Type",
      render: (row) =>
        row.is_stocked ? `Stocked · ${dispositionLabel(row.disposition)}` : "Non-stocked · RMA credit only",
    },
    {
      key: "quantity",
      header: "Qty",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "lotSerial",
      header: "Lot / serial",
      render: (row) =>
        row.serial_number ?? row.lot_number ?? row.untraceable_reason ?? "—",
    },
    {
      key: "unitCost",
      header: "Unit cost",
      numeric: true,
      render: (row) => (row.unit_cost ? formatMoneyGBP(row.unit_cost) : "—"),
    },
    {
      key: "credited",
      header: "Credited",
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
          "Sales return",
          returnStatusLabel(salesReturn.status),
          `RMA ${salesReturn.rma_reference}`,
          soNumber ?? undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
        breadcrumbs={[
          { label: "Sales" },
          { label: "Sales returns", to: "/sales/sales-returns" },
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
              Back
            </Link>
          </>
        }
      />

      <Panel aria-labelledby="return-completeness-title">
        <PanelHead title="Completion" id="return-completeness-title" meta="Two parts" />
        <PanelBody>
          <dl>
            <div className="kv">
              <dt>Stock receipt</dt>
              <dd data-testid="return-stock-state">
                {salesReturn.requires_stock_receipt ? (
                  salesReturn.stock_document_id ? (
                    <span>Recorded ✓</span>
                  ) : (
                    <span>Pending …</span>
                  )
                ) : (
                  <span>Not required ✓</span>
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>Credit note</dt>
              <dd data-testid="return-credit-state">
                {salesReturn.credit_note_id ? (
                  creditNumber ? (
                    <span>
                      Issued ✓ ·{" "}
                      <Link
                        className="row-link"
                        to="/sales/sales-invoices/$salesInvoiceId"
                        params={{ salesInvoiceId: salesReturn.credit_note_id }}
                      >
                        {creditNumber}
                      </Link>
                    </span>
                  ) : (
                    <span>Issued ✓</span>
                  )
                ) : (
                  <span>Pending …</span>
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>Complete</dt>
              <dd data-testid="return-complete-state">
                {salesReturn.is_complete ? "Complete ✓" : "Not complete …"}
              </dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            Stock and credit are recorded separately; neither alone completes
            the return.
          </p>
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="return-detail-meta-title">
            <PanelHead title="RMA detail" id="return-detail-meta-title" meta={salesReturn.reason_code} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">RMA reference</span>
                <span className="doc-meta-value">{salesReturn.rma_reference}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Reason code</span>
                <span className="doc-meta-value">{salesReturn.reason_code}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Sales order</span>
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
                <span className="doc-meta-label">Original invoice</span>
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
                  <span className="doc-meta-label">Reason text</span>
                  <span className="doc-meta-value">{salesReturn.reason_text}</span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="return-lines-title">
            <PanelHead
              title="Return lines"
              id="return-lines-title"
              meta={`${String(salesReturn.lines.length).padStart(2, "0")} lines`}
            />
            <DataTable
              columns={lineColumns}
              rows={salesReturn.lines}
              getRowKey={(row) => row.id}
              caption="Return lines with SKU, stocked or non-stocked type and disposition, quantity, lot or serial, unit cost and credited quantity."
              emptyTitle="No lines"
              emptyMessage="This RMA has no lines."
            />
          </Panel>

          {canProcess && salesReturn.requires_stock_receipt && !salesReturn.stock_document_id ? (
            <Panel aria-labelledby="return-record-receipt-title">
              <PanelHead title="Record stock receipt" id="return-record-receipt-title" meta="Stock in" />
              <PanelBody>
                {receiptError ? (
                  <div className="error-state" role="alert" data-testid="return-receipt-error">
                    {receiptError}
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="return-receipt-date">Document date</label>
                  <Input
                    id="return-receipt-date"
                    aria-label="Return receipt document date"
                    type="date"
                    value={receiptDate}
                    disabled={receiptBusy}
                    onChange={(event) => setReceiptDate(event.target.value)}
                  />
                </div>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table">
                    <caption className="sr-only">
                      Stock receipt lines with location, lot number and
                      serial number per receivable return line.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">SKU</th>
                        <th scope="col">Location *</th>
                        <th scope="col">Lot number</th>
                        <th scope="col">Serial number</th>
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
                                aria-label={`Receipt location for ${line.product_sku}`}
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
                                  {locationsQuery.isPending ? "Loading locations" : "Select location"}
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
                                aria-label={`Receipt lot number for ${line.product_sku}`}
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
                                aria-label={`Receipt serial number for ${line.product_sku}`}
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
                    {receiptBusy ? "Recording…" : "Record receipt"}
                  </Button>
                </div>
              </PanelBody>
            </Panel>
          ) : null}

          {canProcess && !salesReturn.credit_note_id ? (
            <Panel aria-labelledby="return-issue-credit-title">
              <PanelHead title="Issue credit note" id="return-issue-credit-title" meta="Financial side" />
              <PanelBody>
                <div className="field">
                  <label htmlFor="return-credit-date">Document date</label>
                  <Input
                    id="return-credit-date"
                    aria-label="Return credit document date"
                    type="date"
                    value={creditDate}
                    onChange={(event) => setCreditDate(event.target.value)}
                  />
                  <p className="field-hint">
                    Issues the linked credit note for the return lines.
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
                    Issue credit note
                  </Button>
                </div>
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Return rail">
          <Panel aria-labelledby="return-rail-title">
            <PanelHead title="RMA" id="return-rail-title" meta="O2C" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Status</dt>
                  <dd>{returnStatusLabel(salesReturn.status)}</dd>
                </div>
                <div className="kv">
                  <dt>Stock</dt>
                  <dd>{stockDone ? "Recorded ✓" : "Pending …"}</dd>
                </div>
                <div className="kv">
                  <dt>Credit</dt>
                  <dd>{creditDone ? "Issued ✓" : "Pending …"}</dd>
                </div>
                {salesReturn.stock_journal_entry_id ? (
                  <div className="kv">
                    <dt>Stock journal</dt>
                    <dd>Posted</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="return-audit-title">
            <PanelHead title="Audit trail" id="return-audit-title" meta="Events" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Created</dt>
                  <dd>
                    {formatTimestamp(salesReturn.created_at)} · {salesReturn.created_by}
                  </dd>
                </div>
                {salesReturn.received_at ? (
                  <div className="kv">
                    <dt>Received</dt>
                    <dd>
                      {formatTimestamp(salesReturn.received_at)} · {salesReturn.received_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                {salesReturn.credited_at ? (
                  <div className="kv">
                    <dt>Credited</dt>
                    <dd>
                      {formatTimestamp(salesReturn.credited_at)} · {salesReturn.credited_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Updated</dt>
                  <dd>{formatTimestamp(salesReturn.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={creditOpen}
        title="Issue return credit note"
        description={`${salesReturn.document_number}: issue the linked credit note on ${creditDate}? The credit applies to the original invoice first; any excess becomes customer credit.`}
        confirmLabel="Issue credit note"
        busyLabel="Issuing…"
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
