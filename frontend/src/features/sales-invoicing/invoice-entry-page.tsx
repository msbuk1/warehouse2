import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { formatQuantity } from "@/features/inventory/format";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  todayISODate,
} from "@/features/ledger/format";
import { vatCodesQueryOptions } from "@/features/ledger/queries";
import { subtractDecimalStrings } from "@/features/inventory/format";
import { shipmentQueryOptions } from "@/features/fulfilment/queries";
import { isPositiveQuantity, isValidQuantityText } from "@/features/purchasing/schemas";
import { NON_STOCK_PRODUCT_TYPE_CODES } from "@/features/sales/constants";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import type { SalesOrderLineOut } from "@/features/sales/api";
import { trimDecimalZeros } from "@/features/charges/constants";
import { apiErrorMessage } from "./errors";
import {
  createSalesInvoiceAndInvalidate,
  salesInvoiceQueryOptions,
  salesInvoicesQueryOptions,
} from "./queries";

export interface InvoiceEntryPageProps {
  shipmentId?: string;
  salesOrderId?: string;
  canIssue: boolean;
}

interface DraftLine {
  key: string;
  salesOrderLineId: string;
  shipmentLineId: string | null;
  sku: string;
  description: string;
  productTypeCode: string;
  uomCode: string;
  shippedLabel: string;
  invoicedBeforeLabel: string;
  remainingLabel: string;
  remaining: string;
  unitPrice: string;
  discountPercent: string;
  vatRatePct: string | null;
  vatCodeId: string | null;
  quantity: string;
}

/** Divide two decimal strings, floored to 4dp (quantities are >= 0 here). */
function divideDecimal4(numerator: string, denominator: string): string {
  const parse = (value: string): { scaled: bigint; scale: number } => {
    const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value.trim());
    const sign = match?.[1] === "-" ? -1n : 1n;
    const int = match?.[2] ?? "0";
    const frac = match?.[3] ?? "";
    const digits = `${int || "0"}${frac}`.replace(/^0+(?=\d)/, "") || "0";
    return { scaled: sign * BigInt(digits), scale: frac.length };
  };
  const n = parse(numerator);
  const d = parse(denominator);
  if (d.scaled === 0n) return "0";
  // result * 10^4 = n.scaled * 10^(d.scale+4) / (d.scaled * 10^n.scale)
  const exponent = d.scale + 4 - n.scale;
  let num = n.scaled;
  let den = d.scaled;
  if (exponent >= 0) num *= 10n ** BigInt(exponent);
  else den *= 10n ** BigInt(-exponent);
  let quotient = den === 0n ? 0n : num / den;
  if (quotient < 0n && num % den !== 0n) quotient += 1n; // toward zero
  const negative = quotient < 0n;
  const digits = (negative ? -quotient : quotient).toString().padStart(5, "0");
  const body = `${digits.slice(0, -4) || "0"}.${digits.slice(-4)}`;
  return trimDecimalZeros(negative ? `-${body}` : body);
}

function trimQty(value: string): string {
  return trimDecimalZeros(value);
}

/**
 * Invoice from a dispatched shipment, or non-stock lines from an
 * acknowledged sales order (feature 17). Quantities default to the
 * remaining invoiceable amount and are editable down; the client
 * blocks anything above shipped − already invoiced (stock, in sales
 * units via the SO line conversion) or ordered − closed − invoiced
 * (non-stock). Price/discount/VAT snapshots are copied from the
 * order; VAT code is the one field the API accepts per line.
 * Charges copy server-side at issue (ORDER once, SHIPMENT from the
 * shipment charge rows) — listed read-only below, never edited here.
 */
export function InvoiceEntryPage({ shipmentId, salesOrderId, canIssue }: InvoiceEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [drafts, setDrafts] = useState<Record<string, DraftLine>>({});
  const [initializedKey, setInitializedKey] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const shipmentQuery = useQuery({
    ...shipmentQueryOptions(shipmentId ?? ""),
    enabled: Boolean(shipmentId),
    retry: false,
  });
  const shipment = shipmentQuery.data?.data ?? null;
  const effectiveSalesOrderId = salesOrderId ?? shipment?.sales_order_id ?? "";
  const soQuery = useQuery({
    ...salesOrderQueryOptions(effectiveSalesOrderId),
    enabled: Boolean(effectiveSalesOrderId),
    retry: false,
  });
  const so = soQuery.data?.data ?? null;

  // Live invoices for this order -> invoiced stock qty per shipment line.
  const invoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      salesOrderId: effectiveSalesOrderId || undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(effectiveSalesOrderId),
    retry: false,
  });
  const liveInvoiceIds = useMemo(
    () =>
      (invoicesQuery.data?.data ?? [])
        .filter((row) => row.status !== "VOID")
        .map((row) => row.id),
    [invoicesQuery.data?.data],
  );
  const invoiceDetailQueries = useQueries({
    queries: liveInvoiceIds.map((id) => salesInvoiceQueryOptions(id)),
  });
  const invoicedStockByShipmentLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of invoiceDetailQueries) {
      const detail = q.data?.data;
      if (!detail) continue;
      for (const line of detail.lines) {
        if (!line.shipment_line_id) continue;
        const current = map.get(line.shipment_line_id) ?? "0";
        map.set(
          line.shipment_line_id,
          addDecimalStrings(current, line.quantity_stock_uom),
        );
      }
    }
    return map;
  }, [invoiceDetailQueries]);

  const vatCodesQuery = useQuery(vatCodesQueryOptions());

  const soLineById = useMemo(
    () => new Map((so?.lines ?? []).map((row) => [row.id, row])),
    [so?.lines],
  );

  const baseLines = useMemo<DraftLine[]>(() => {
    if (!so) return [];
    const rows: DraftLine[] = [];
    const nonStock = (line: SalesOrderLineOut) =>
      NON_STOCK_PRODUCT_TYPE_CODES.has(line.product_type_code.toUpperCase());

    if (shipment) {
      for (const sLine of shipment.lines) {
        const soLine = soLineById.get(sLine.sales_order_line_id);
        if (!soLine) continue;
        const shippedStock = sLine.quantity_shipped ?? "0";
        const invoicedStock = invoicedStockByShipmentLine.get(sLine.id) ?? "0";
        const remainingStock = subtractDecimalStrings(shippedStock, invoicedStock);
        const remainingSales =
          compareDecimalStrings(remainingStock, "0") > 0
            ? divideDecimal4(remainingStock, soLine.sales_uom_conversion || "1")
            : "0";
        rows.push({
          key: `ship-${sLine.id}`,
          salesOrderLineId: soLine.id,
          shipmentLineId: sLine.id,
          sku: sLine.product_sku,
          description: soLine.product_description,
          productTypeCode: sLine.product_type_code,
          uomCode: soLine.uom_code,
          shippedLabel: `${formatQuantity(shippedStock)} ${soLine.stock_uom_code}`,
          invoicedBeforeLabel: `${formatQuantity(invoicedStock)} ${soLine.stock_uom_code}`,
          remainingLabel: `${formatQuantity(remainingSales)} ${soLine.uom_code}`,
          remaining: remainingSales,
          unitPrice: soLine.unit_price,
          discountPercent: soLine.discount_percent,
          vatRatePct: soLine.vat_rate_pct,
          vatCodeId: soLine.vat_code_id,
          quantity: remainingSales,
        });
      }
    }
    // Non-stock lines: invoiceable from the acknowledged order, with or
    // without a shipment in a mixed invoice.
    for (const soLine of so.lines) {
      if (!nonStock(soLine)) continue;
      const remaining = subtractDecimalStrings(
        subtractDecimalStrings(soLine.quantity, soLine.quantity_closed),
        soLine.quantity_invoiced,
      );
      const clamped = compareDecimalStrings(remaining, "0") > 0 ? remaining : "0";
      rows.push({
        key: `so-${soLine.id}`,
        salesOrderLineId: soLine.id,
        shipmentLineId: null,
        sku: soLine.product_sku,
        description: soLine.product_description,
        productTypeCode: soLine.product_type_code,
        uomCode: soLine.uom_code,
        shippedLabel: "NON-STOCK — NO SHIPMENT",
        invoicedBeforeLabel: `${formatQuantity(soLine.quantity_invoiced)} ${soLine.uom_code}`,
        remainingLabel: `${formatQuantity(clamped)} ${soLine.uom_code}`,
        remaining: clamped,
        unitPrice: soLine.unit_price,
        discountPercent: soLine.discount_percent,
        vatRatePct: soLine.vat_rate_pct,
        vatCodeId: soLine.vat_code_id,
        quantity: clamped,
      });
    }
    return rows;
  }, [so, shipment, soLineById, invoicedStockByShipmentLine]);

  const initKey = `${shipmentId ?? ""}:${effectiveSalesOrderId}:${baseLines.map((l) => l.key).join(",")}`;
  if (baseLines.length > 0 && initKey !== initializedKey) {
    const seeded: Record<string, DraftLine> = {};
    for (const line of baseLines) {
      seeded[line.key] = { ...line, quantity: line.quantity };
    }
    setDrafts(seeded);
    setInitializedKey(initKey);
  }

  const lines = baseLines.map((line) => drafts[line.key] ?? line);
  const included = lines.filter(
    (line) => line.quantity.trim() !== "" && line.quantity.trim() !== "0",
  );
  const lineError = (line: DraftLine): string | null => {
    const qty = line.quantity.trim();
    if (qty === "") return null;
    if (!isValidQuantityText(qty)) return "QUANTITY MUST BE A NUMBER";
    if (compareDecimalStrings(qty, "0") < 0) return "QUANTITY MUST BE 0 OR MORE";
    if (compareDecimalStrings(qty, line.remaining) > 0) {
      return `ABOVE REMAINING ${line.remainingLabel} — SHIPPED LESS ALREADY INVOICED`;
    }
    return null;
  };
  const anyLineError = lines.some((line) => lineError(line) !== null);
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(documentDate);
  const canSubmit =
    canIssue &&
    Boolean(so) &&
    included.length > 0 &&
    included.every((line) => isPositiveQuantity(line.quantity)) &&
    !anyLineError &&
    dateValid &&
    !busy;

  const charges = useMemo(() => {
    const rows: Array<{ label: string; source: string; amount: string }> = [];
    for (const charge of so?.charges ?? []) {
      rows.push({
        label: charge.definition_name ?? charge.definition_code,
        source: "ORDER — COPIED ONCE, ON THE FIRST INVOICE",
        amount: charge.amount,
      });
    }
    for (const charge of shipment?.charges ?? []) {
      rows.push({
        label: charge.definition_name ?? charge.definition_code,
        source: "SHIPMENT — RECALCULATED AT DISPATCH",
        amount: charge.amount,
      });
    }
    return rows;
  }, [so?.charges, shipment?.charges]);

  const handleSubmit = async () => {
    if (!canSubmit || !so) return;
    setFormError(null);
    setBusy(true);
    try {
      const created = await createSalesInvoiceAndInvalidate(queryClient, {
        sales_order_id: so.id,
        document_date: documentDate,
        lines: included.map((line) => ({
          sales_order_line_id: line.salesOrderLineId,
          quantity: trimQty(line.quantity.trim()),
          shipment_line_id: line.shipmentLineId,
          ...(line.vatCodeId ? { vat_code_id: line.vatCodeId } : {}),
        })),
      });
      void navigate({
        to: "/sales/sales-invoices/$salesInvoiceId",
        params: { salesInvoiceId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, "THE SALES INVOICE COULD NOT BE ISSUED."));
    } finally {
      setBusy(false);
    }
  };

  const shipmentDispatched = !shipment || shipment.status === "DISPATCHED";
  const loading = soQuery.isPending || (shipmentId ? shipmentQuery.isPending : false);

  const checks = [
    { label: "PERMISSION", value: canIssue ? "ISSUE" : "DENIED", ok: canIssue },
    {
      label: "DISPATCHED",
      value: shipment ? (shipmentDispatched ? "DISPATCHED" : shipment.status) : "N/A",
      ok: shipmentDispatched,
    },
    {
      label: "LINES",
      value: included.length > 0 && !anyLineError ? `${included.length} LINES` : "INVALID",
      ok: included.length > 0 && !anyLineError,
    },
    { label: "DOCUMENT DATE", value: dateValid ? documentDate : "NOT SET", ok: dateValid },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title="NEW SALES INVOICE"
        subtitle={
          shipment
            ? `FROM ${shipment.document_number} · ${so?.document_number ?? ""}`
            : `FROM ${so?.document_number ?? "SALES ORDER"} · NON-STOCK LINES`
        }
        breadcrumbs={[
          { label: "SALES" },
          { label: "SALES INVOICES", to: "/sales/sales-invoices" },
          { label: "NEW INVOICE" },
        ]}
        actions={
          shipment ? (
            <Link className="btn" to="/sales/shipments/$shipmentId" params={{ shipmentId: shipment.id }}>
              [ BACK TO SHIPMENT ]
            </Link>
          ) : so ? (
            <Link className="btn" to="/sales/sales-orders/$salesOrderId" params={{ salesOrderId: so.id }}>
              [ BACK TO ORDER ]
            </Link>
          ) : (
            <Link className="btn" to="/sales/sales-invoices">
              [ CANCEL ]
            </Link>
          )
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="invoice-form-error">
          [!] {formError}
        </div>
      ) : null}
      {!canIssue ? (
        <div className="error-state" role="alert">
          [!] sales:invoice:issue IS REQUIRED TO ISSUE A SALES INVOICE.
        </div>
      ) : null}
      {shipment && !shipmentDispatched ? (
        <div className="error-state" role="alert" data-testid="invoice-not-dispatched">
          [!] THIS SHIPMENT IS NOT DISPATCHED — ONLY DISPATCHED QUANTITY CAN
          BE INVOICED.
        </div>
      ) : null}

      <Panel aria-labelledby="invoice-entry-meta-title">
        <PanelHead title="INVOICE" id="invoice-entry-meta-title" meta="ISSUES ON ENTRY" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <span className="doc-meta-label">SALES ORDER</span>
            <span className="doc-meta-value" data-testid="invoice-entry-so">
              {so?.document_number ?? "—"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">CUSTOMER</span>
            <span className="doc-meta-value">
              {[so?.customer_code, so?.customer_name].filter(Boolean).join(" · ") || "—"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">SHIPMENT</span>
            <span className="doc-meta-value">
              {shipment ? shipment.document_number : "— NON-STOCK ONLY"}
            </span>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-document-date">
              DOCUMENT DATE *
            </label>
            <Input
              id="invoice-document-date"
              aria-label="Invoice document date"
              type="date"
              value={documentDate}
              disabled={!canIssue}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              DOCUMENT DATE = ACCOUNTING DATE (TAX POINT). AR CUTOFF:
              PRIOR-PERIOD DATES ARE REJECTED AFTER MONTH END.
            </p>
          </div>
        </div>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-entry-lines-title">
            <PanelHead title="LINES" id="invoice-entry-lines-title" meta="EDITABLE DOWN ONLY" />
            {loading ? (
              <div className="empty-state">
                <strong>LOADING LINES</strong>
                READING SHIPPED AND INVOICED QUANTITIES.
              </div>
            ) : soQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!] {apiErrorMessage(soQuery.error, "THE SALES ORDER COULD NOT BE LOADED.")}
                </div>
              </PanelBody>
            ) : lines.length === 0 ? (
              <div className="empty-state">
                <strong>NO INVOICEABLE LINES</strong>
                NO DISPATCHED STOCK QUANTITY REMAINS, AND NO NON-STOCK LINE
                HAS AN UNINVOICED BALANCE.
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    Invoice lines with shipped, already invoiced and remaining
                    quantities, copied price, discount and VAT, and the
                    quantity to invoice now.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">SHIPPED</th>
                      <th scope="col">INVOICED SO FAR</th>
                      <th scope="col">REMAINING</th>
                      <th scope="col" className="num">UNIT PRICE</th>
                      <th scope="col" className="num">DISC %</th>
                      <th scope="col">VAT</th>
                      <th scope="col" className="num">INVOICE QTY</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const error = lineError(line);
                      return (
                        <tr key={line.key} data-testid={`invoice-line-${index}`}>
                          <td className="col-sku">
                            <span className="sku">{line.sku}</span>
                            <span className="cell-sub">
                              {" "}
                              · {line.description} · {line.productTypeCode}
                            </span>
                          </td>
                          <td>{line.shippedLabel}</td>
                          <td>{line.invoicedBeforeLabel}</td>
                          <td data-testid={`invoice-line-remaining-${index}`}>
                            {line.remainingLabel}
                          </td>
                          <td className="num">{formatMoneyGBP(line.unitPrice)}</td>
                          <td className="num">{trimDecimalZeros(line.discountPercent)}</td>
                          <td>
                            <Select
                              id={`invoice-line-${index}-vat`}
                              aria-label={`VAT code for ${line.sku}`}
                              value={line.vatCodeId ?? ""}
                              disabled={!canIssue}
                              onChange={(event) =>
                                setDrafts((current) => ({
                                  ...current,
                                  [line.key]: {
                                    ...(current[line.key] ?? line),
                                    vatCodeId: event.target.value || null,
                                  },
                                }))
                              }
                            >
                              <option value="">ORDER SNAPSHOT</option>
                              {(vatCodesQuery.data?.data ?? []).map((code) => (
                                <option key={code.id} value={code.id}>
                                  {code.code} · {code.name}
                                </option>
                              ))}
                            </Select>
                            <span className="field-hint">
                              {line.vatRatePct ? `${trimDecimalZeros(line.vatRatePct)}%` : "—"}
                            </span>
                          </td>
                          <td className="num col-qty">
                            <Input
                              id={`invoice-line-${index}-qty`}
                              aria-label={`Invoice quantity for ${line.sku}`}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={line.quantity}
                              autoComplete="off"
                              disabled={!canIssue}
                              aria-invalid={error ? true : undefined}
                              onChange={(event) =>
                                setDrafts((current) => ({
                                  ...current,
                                  [line.key]: {
                                    ...(current[line.key] ?? line),
                                    quantity: event.target.value,
                                  },
                                }))
                              }
                            />
                            {error ? (
                              <p className="field-error" data-testid={`invoice-line-error-${index}`}>
                                [!] {error}
                              </p>
                            ) : (
                              <p className="field-hint">0 = LEAVE THIS LINE OUT</p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel aria-labelledby="invoice-entry-charges-title">
            <PanelHead title="CHARGES COPIED AT ISSUE" id="invoice-entry-charges-title" meta="READ ONLY" />
            <PanelBody>
              {charges.length === 0 ? (
                <p className="doc-summary-note">NO ORDER OR SHIPMENT CHARGES TO COPY.</p>
              ) : (
                <ul className="checks-list">
                  {charges.map((charge, index) => (
                    <li key={`${charge.label}-${index}`}>
                      <span className="check-label">
                        {charge.label} · {charge.source}
                      </span>
                      <span className="check-value">{formatMoneyGBP(charge.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="checks-note">
                CHARGES ARE COPIED SERVER-SIDE AT ISSUE: ORDER CHARGES ONCE,
                SHIPMENT CHARGES FROM THE DISPATCHED SHIPMENT. DUE DATE IS
                SET FROM THE CUSTOMER PAYMENT TERMS AND SHOWN ON THE ISSUED
                INVOICE.
              </p>
            </PanelBody>
          </Panel>
        </div>

        <aside className="rail" aria-label="Invoice checks">
          <Panel aria-labelledby="invoice-entry-checks-title">
            <PanelHead title="CHECKS" id="invoice-entry-checks-title" meta="BEFORE ISSUE" />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li key={check.label} className={check.ok ? "check-ok" : "check-warn"}>
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note">
                ISSUING POSTS DR AR / CR REVENUE AND VAT IN ONE JOURNAL. COGS
                IS NEVER POSTED AGAIN. AN ISSUED INVOICE IS FROZEN.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit}
                data-testid="invoice-issue-submit"
                onClick={() => void handleSubmit()}
              >
                {busy ? "[ ISSUING ... ]" : "[ ISSUE INVOICE ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
