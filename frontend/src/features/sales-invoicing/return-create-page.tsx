import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { formatQuantity, subtractDecimalStrings } from "@/features/inventory/format";
import { compareDecimalStrings } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import { isPositiveQuantity, isValidQuantityText } from "@/features/purchasing/schemas";
import { NON_STOCK_PRODUCT_TYPE_CODES } from "@/features/sales/constants";
import { salesOrdersQueryOptions, salesOrderQueryOptions } from "@/features/sales/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import { DISPOSITION_OPTIONS } from "./constants";
import {
  createSalesReturnAndInvalidate,
  salesInvoiceQueryOptions,
  salesInvoicesQueryOptions,
  salesReturnQueryOptions,
  salesReturnsQueryOptions,
} from "./queries";

export interface ReturnCreatePageProps {
  canProcess: boolean;
}

interface DraftLine {
  quantity: string;
  isStocked: boolean;
  disposition: string;
  shipmentLineId: string;
  lotNumber: string;
  serialNumber: string;
  untraceableReason: string;
}

const baseDraft = (): DraftLine => ({
  quantity: "0",
  isStocked: true,
  disposition: "RESTOCK",
  shipmentLineId: "",
  lotNumber: "",
  serialNumber: "",
  untraceableReason: "",
});

/**
 * Open an RMA against a sales order (feature 17, DEC-24). Each
 * included line is either stocked with a disposition
 * (RESTOCK / QUARANTINE / SCRAP) or a non-stocked credit-only RMA.
 * Return quantity is capped at invoiced quantity net of prior
 * returns per SO line. For stocked RESTOCK/QUARANTINE lines on
 * tracked products the client requires a lot/serial (typed or via
 * the dispatched shipment line, from which the server derives the
 * exact allocation lot/serial) or an untraceable reason — mirroring
 * the backend gate. Reason code is mandatory.
 */
export function ReturnCreatePage({ canProcess }: ReturnCreatePageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [salesOrderId, setSalesOrderId] = useState("");
  const [salesInvoiceId, setSalesInvoiceId] = useState("");
  const [rmaReference, setRmaReference] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [drafts, setDrafts] = useState<Record<string, DraftLine>>({});
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ordersQuery = useQuery(salesOrdersQueryOptions({ pageSize: 100 }));
  const soQuery = useQuery({
    ...salesOrderQueryOptions(salesOrderId),
    enabled: Boolean(salesOrderId),
    retry: false,
  });
  const so = soQuery.data?.data ?? null;

  const invoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      salesOrderId: salesOrderId || undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(salesOrderId),
    retry: false,
  });
  const invoices = useMemo(
    () =>
      (invoicesQuery.data?.data ?? []).filter((row) => row.status !== "VOID"),
    [invoicesQuery.data?.data],
  );

  // Prior returns for this order -> already-returned qty per SO line.
  const priorReturnsQuery = useQuery({
    ...salesReturnsQueryOptions({
      salesOrderId: salesOrderId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(salesOrderId),
    retry: false,
  });
  const priorReturnIds = useMemo(
    () => (priorReturnsQuery.data?.data ?? []).map((row) => row.id),
    [priorReturnsQuery.data?.data],
  );
  const priorReturnDetails = useQueries({
    queries: priorReturnIds.map((id) => salesReturnQueryOptions(id)),
  });
  const returnedBySoLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of priorReturnDetails) {
      const detail = q.data?.data;
      if (!detail) continue;
      for (const line of detail.lines) {
        const current = map.get(line.sales_order_line_id) ?? "0";
        map.set(
          line.sales_order_line_id,
          subtractDecimalStrings(current, `-${line.quantity}`),
        );
      }
    }
    return map;
  }, [priorReturnDetails]);

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );

  const rows = useMemo(
    () =>
      (so?.lines ?? []).map((line) => {
        const invoiced = line.quantity_invoiced;
        const returned = returnedBySoLine.get(line.id) ?? "0";
        const remainingRaw = subtractDecimalStrings(invoiced, returned);
        const remaining =
          compareDecimalStrings(remainingRaw, "0") > 0 ? remainingRaw : "0";
        const isNonStockType = NON_STOCK_PRODUCT_TYPE_CODES.has(
          line.product_type_code.toUpperCase(),
        );
        return { line, remaining, isNonStockType };
      }),
    [so?.lines, returnedBySoLine],
  );

  if (so && initializedFor !== so.id) {
    setInitializedFor(so.id);
    const seeded: Record<string, DraftLine> = {};
    for (const row of rows) {
      seeded[row.line.id] = {
        ...baseDraft(),
        isStocked: !row.isNonStockType,
      };
    }
    setDrafts(seeded);
  }

  const draftFor = (lineId: string, fallbackStocked: boolean): DraftLine =>
    drafts[lineId] ?? { ...baseDraft(), isStocked: fallbackStocked };
  const updateDraft = (lineId: string, patch: Partial<DraftLine>, fallbackStocked: boolean) => {
    setDrafts((current) => ({
      ...current,
      [lineId]: { ...draftFor(lineId, fallbackStocked), ...patch },
    }));
  };

  const included = rows.filter((row) =>
    isPositiveQuantity(draftFor(row.line.id, !row.isNonStockType).quantity),
  );

  const lineError = (row: (typeof rows)[number]): string | null => {
    const draft = draftFor(row.line.id, !row.isNonStockType);
    const qty = draft.quantity.trim();
    if (qty === "" || compareDecimalStrings(qty, "0") === 0) return null;
    if (!isValidQuantityText(qty)) return t("sales-invoicing.quantity-must-be-a-number", "Quantity must be a number");
    if (!isPositiveQuantity(qty)) return null;
    if (compareDecimalStrings(qty, row.remaining) > 0) {
      return t(
        "sales-invoicing.above-invoiced-remaining-remaining",
        "Above invoiced remaining {remaining}",
        { remaining: formatQuantity(row.remaining) },
      );
    }
    if (draft.isStocked && !row.isNonStockType) {
      if (!draft.disposition) return t(
        "sales-invoicing.disposition-is-required-for-a-stocked-line",
        "Disposition is required for a stocked line",
      );
      if (draft.disposition === "RESTOCK" || draft.disposition === "QUARANTINE") {
        const product = productById.get(row.line.product_id);
        const tracked = Boolean(product?.lot_tracked || product?.serial_tracked);
        if (
          tracked &&
          !draft.lotNumber.trim() &&
          !draft.serialNumber.trim() &&
          !draft.shipmentLineId &&
          !draft.untraceableReason.trim()
        ) {
          return t(
            "sales-invoicing.tracked-item-record-lot-serial-or-an",
            "Tracked item: record lot/serial or an untraceable reason",
          );
        }
      }
    }
    return null;
  };
  const anyError = rows.some((row) => lineError(row) !== null);
  const canSubmit =
    canProcess &&
    Boolean(so) &&
    rmaReference.trim() !== "" &&
    reasonCode.trim() !== "" &&
    included.length > 0 &&
    included.every((row) => lineError(row) === null) &&
    !anyError &&
    !busy;

  // Resolve the chosen invoice's shipment line per SO line (for the
  // payload link) when an invoice is selected.
  const selectedInvoiceQuery = useQuery({
    ...salesInvoiceQueryOptions(salesInvoiceId),
    enabled: Boolean(salesInvoiceId),
    retry: false,
  });
  const invoiceLineBySoLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const line of selectedInvoiceQuery.data?.data.lines ?? []) {
      map.set(line.sales_order_line_id, line.id);
    }
    return map;
  }, [selectedInvoiceQuery.data?.data.lines]);

  const handleSubmit = async () => {
    if (!canSubmit || !so) return;
    setBusy(true);
    setFormError(null);
    try {
      const created = await createSalesReturnAndInvalidate(queryClient, {
        sales_order_id: so.id,
        rma_reference: rmaReference.trim(),
        reason_code: reasonCode.trim(),
        ...(reasonText.trim() ? { reason_text: reasonText.trim() } : {}),
        ...(salesInvoiceId ? { sales_invoice_id: salesInvoiceId } : {}),
        lines: included.map((row) => {
          const draft = draftFor(row.line.id, !row.isNonStockType);
          const stocked = !row.isNonStockType && draft.isStocked;
          return {
            sales_order_line_id: row.line.id,
            quantity: draft.quantity.trim(),
            is_stocked: stocked,
            disposition: stocked ? draft.disposition : null,
            ...(invoiceLineBySoLine.get(row.line.id)
              ? { sales_invoice_line_id: invoiceLineBySoLine.get(row.line.id) }
              : {}),
            ...(draft.shipmentLineId ? { shipment_line_id: draft.shipmentLineId } : {}),
            ...(draft.lotNumber.trim() ? { lot_number: draft.lotNumber.trim() } : {}),
            ...(draft.serialNumber.trim()
              ? { serial_number: draft.serialNumber.trim() }
              : {}),
            ...(draft.untraceableReason.trim()
              ? { untraceable_reason: draft.untraceableReason.trim() }
              : {}),
          };
        }),
      });
      void navigate({
        to: "/sales/sales-returns/$salesReturnId",
        params: { salesReturnId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, t("sales-invoicing.the-rma-could-not-be-opened", "The RMA could not be opened.")));
    } finally {
      setBusy(false);
    }
  };

  const checks = [
    { label: t("common.permission", "Permission"), value: canProcess ? t("sales-invoicing.process", "Process") : t("common.denied", "Denied"), ok: canProcess },
    { label: t("common.sales-order", "Sales order"), value: so ? so.document_number : t("common.not-set", "Not set"), ok: Boolean(so) },
    {
      label: t("sales-invoicing.rma-reference", "RMA reference"),
      value: rmaReference.trim() ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: rmaReference.trim() !== "",
    },
    {
      label: t("sales-invoicing.reason-code-2", "Reason code"),
      value: reasonCode.trim() ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: reasonCode.trim() !== "",
    },
    {
      label: t("common.lines", "Lines"),
      value: included.length > 0 && !anyError ? t("sales-invoicing.included-lines", "{included} lines", { included: included.length }) : t("sales-invoicing.invalid", "Invalid"),
      ok: included.length > 0 && !anyError,
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={t("sales-invoicing.new-sales-return-rma", "New sales return, RMA")}
        subtitle={t(
          "sales-invoicing.stock-and-credit-are-recorded-separately-after",
          "Stock and credit are recorded separately after creation",
        )}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("sales-invoicing.sales-returns", "Sales returns"), to: "/sales/sales-returns" },
          { label: t("sales-invoicing.new-rma", "New RMA") },
        ]}
        actions={
          <Link className="btn" to="/sales/sales-returns">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="return-form-error">
          {formError}
        </div>
      ) : null}
      {!canProcess ? (
        <div className="error-state" role="alert">
          {t(
            "sales-invoicing.sales-return-process-is-required-to-open",
            "sales:return:process is required to open an RMA.",
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="return-create-meta-title">
        <PanelHead title={t("sales-invoicing.rma-2", "RMA")} id="return-create-meta-title" meta={t("common.open", "Open")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-so">{t("sales-invoicing.sales-order", "Sales order *")}</label>
            <Select
              id="return-so"
              aria-label={t("common.sales-order", "Sales order")}
              value={salesOrderId}
              disabled={!canProcess}
              onChange={(event) => {
                setSalesOrderId(event.target.value);
                setSalesInvoiceId("");
                setInitializedFor(null);
                setDrafts({});
                setFormError(null);
              }}
            >
              <option value="">
                {ordersQuery.isPending ? t("sales-invoicing.loading-orders", "Loading orders") : t("sales-invoicing.select-sales-order", "Select sales order")}
              </option>
              {(ordersQuery.data?.data ?? []).map((order) => (
                <option key={order.id} value={order.id}>
                  {order.document_number} · {order.customer_code ?? ""} {order.customer_name ?? ""}
                </option>
              ))}
            </Select>
            {so ? (
              <p className="field-hint">
                {[so.customer_code, so.customer_name].filter(Boolean).join(" · ") || "—"}
              </p>
            ) : null}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-invoice">{t("sales-invoicing.original-invoice", "Original invoice")}</label>
            <Select
              id="return-invoice"
              aria-label={t("sales-invoicing.original-sales-invoice", "Original sales invoice")}
              value={salesInvoiceId}
              disabled={!canProcess || !salesOrderId}
              onChange={(event) => setSalesInvoiceId(event.target.value)}
            >
              <option value="">{t("sales-invoicing.none-order-only", "None — order only")}</option>
              {invoices.map((invoice) => (
                <option key={invoice.id} value={invoice.id}>
                  {invoice.document_number} · {invoice.document_date}
                </option>
              ))}
            </Select>
            <p className="field-hint">{t("sales-invoicing.one-original-invoice-per-return", "One original invoice per return")}</p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-rma-ref">{t("sales-invoicing.rma-reference-2", "RMA reference *")}</label>
            <Input
              id="return-rma-ref"
              aria-label={t("sales-invoicing.rma-reference", "RMA reference")}
              autoComplete="off"
              maxLength={100}
              value={rmaReference}
              disabled={!canProcess}
              placeholder={t("sales-invoicing.e-g-customer-rma-44", "e.g. Customer RMA 44")}
              onChange={(event) => setRmaReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-reason-code">{t("sales-invoicing.reason-code", "Reason code *")}</label>
            <Input
              id="return-reason-code"
              aria-label={t("sales-invoicing.return-reason-code", "Return reason code")}
              autoComplete="off"
              maxLength={50}
              value={reasonCode}
              disabled={!canProcess}
              placeholder={t("sales-invoicing.e-g-damaged", "e.g. Damaged")}
              aria-invalid={reasonCode.trim() === "" ? true : undefined}
              onChange={(event) => setReasonCode(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-reason-text">{t("sales-invoicing.reason-text-2", "Reason text")}</label>
            <Input
              id="return-reason-text"
              aria-label={t("sales-invoicing.return-reason-text", "Return reason text")}
              autoComplete="off"
              maxLength={500}
              value={reasonText}
              disabled={!canProcess}
              onChange={(event) => setReasonText(event.target.value)}
            />
          </div>
        </div>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="return-create-lines-title">
            <PanelHead title={t("sales-invoicing.return-lines", "Return lines")} id="return-create-lines-title" meta={t("sales-invoicing.qty-0-leave-out", "Qty 0 = leave out")} />
            {!salesOrderId ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.no-sales-order-selected", "No sales order selected")}</strong>
                {t(
                  "sales-invoicing.select-an-order-to-see-its-invoiced",
                  "Select an order to see its invoiced lines.",
                )}
              </div>
            ) : soQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.loading-order-lines", "Loading order lines")}</strong>
              </div>
            ) : rows.length === 0 ? (
              <div className="empty-state">
                <strong>{t("common.no-lines", "No lines")}</strong>
                {t("sales-invoicing.this-order-has-no-lines", "This order has no lines.")}
              </div>
            ) : (
              <div className="stack">
                {rows.map((row, index) => {
                  const draft = draftFor(row.line.id, !row.isNonStockType);
                  const error = lineError(row);
                  const stocked = !row.isNonStockType && draft.isStocked;
                  const product = productById.get(row.line.product_id);
                  const tracked = Boolean(product?.lot_tracked || product?.serial_tracked);
                  return (
                    <Panel key={row.line.id} aria-labelledby={`return-line-${index}-title`}>
                      <PanelHead
                        title={`${row.line.product_sku} — ${row.line.product_description}`}
                        id={`return-line-${index}-title`}
                        meta={t(
                          "sales-invoicing.invoiced-remaining-remaining",
                          "Invoiced remaining {remaining}",
                          { remaining: formatQuantity(row.remaining) },
                        )}
                      />
                      <div className="doc-meta-grid">
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-qty`}>
                            {t("sales-invoicing.return-qty", "Return qty *")}
                          </label>
                          <Input
                            id={`return-line-${index}-qty`}
                            aria-label={t(
                              "sales-invoicing.return-quantity-for-product-sku",
                              "Return quantity for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={draft.quantity}
                            autoComplete="off"
                            disabled={!canProcess}
                            aria-invalid={error ? true : undefined}
                            onChange={(event) =>
                              updateDraft(row.line.id, { quantity: event.target.value }, !row.isNonStockType)
                            }
                          />
                          {error ? (
                            <p className="field-error" data-testid={`return-line-error-${index}`}>
                              {error}
                            </p>
                          ) : (
                            <p className="field-hint">
                              {row.isNonStockType ? t(
                                "sales-invoicing.invoiced-quantity-invoiced-uom-code-product-type-code-rma-cr",
                                "Invoiced {quantityInvoiced} {uomCode} · {productTypeCode} · RMA credit only",
                                { quantityInvoiced: formatQuantity(row.line.quantity_invoiced), uomCode: row.line.uom_code, productTypeCode: row.line.product_type_code },
                              ) : t(
                                "sales-invoicing.invoiced-quantity-invoiced-uom-code-product-type-code",
                                "Invoiced {quantityInvoiced} {uomCode} · {productTypeCode}",
                                { quantityInvoiced: formatQuantity(row.line.quantity_invoiced), uomCode: row.line.uom_code, productTypeCode: row.line.product_type_code },
                              )}
                            </p>
                          )}
                        </div>
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-stocked`}>
                            {t("sales-invoicing.line-type", "Line type")}
                          </label>
                          <Select
                            id={`return-line-${index}-stocked`}
                            aria-label={t(
                              "sales-invoicing.stocked-or-non-stocked-for-product-sku",
                              "Stocked or non-stocked for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            value={stocked ? "STOCKED" : "NON_STOCKED"}
                            disabled={!canProcess || row.isNonStockType}
                            onChange={(event) =>
                              updateDraft(
                                row.line.id,
                                { isStocked: event.target.value === "STOCKED" },
                                !row.isNonStockType,
                              )
                            }
                          >
                            <option value="STOCKED">{t("sales-invoicing.stocked", "Stocked")}</option>
                            <option value="NON_STOCKED">{t("sales-invoicing.non-stocked-credit-only", "Non-stocked, credit only")}</option>
                          </Select>
                        </div>
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-disposition`}>
                            {t("sales-invoicing.disposition", "Disposition")}
                          </label>
                          <Select
                            id={`return-line-${index}-disposition`}
                            aria-label={t(
                              "sales-invoicing.disposition-for-product-sku",
                              "Disposition for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            value={stocked ? draft.disposition : ""}
                            disabled={!canProcess || !stocked}
                            onChange={(event) =>
                              updateDraft(row.line.id, { disposition: event.target.value }, !row.isNonStockType)
                            }
                          >
                            {stocked ? null : <option value="">{t("sales-invoicing.credit-only", "— credit only")}</option>}
                            {DISPOSITION_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </Select>
                        </div>
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-lot`}>
                            {t("common.lot-number", "Lot number")}
                          </label>
                          <Input
                            id={`return-line-${index}-lot`}
                            aria-label={t(
                              "sales-invoicing.lot-number-for-product-sku",
                              "Lot number for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            autoComplete="off"
                            maxLength={100}
                            value={draft.lotNumber}
                            disabled={!canProcess || !stocked}
                            placeholder={tracked ? t("sales-invoicing.required-if-tracked", "Required if tracked") : t("common.optional", "Optional")}
                            onChange={(event) =>
                              updateDraft(row.line.id, { lotNumber: event.target.value }, !row.isNonStockType)
                            }
                          />
                        </div>
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-serial`}>
                            {t("common.serial-number", "Serial number")}
                          </label>
                          <Input
                            id={`return-line-${index}-serial`}
                            aria-label={t(
                              "sales-invoicing.serial-number-for-product-sku",
                              "Serial number for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            autoComplete="off"
                            maxLength={100}
                            value={draft.serialNumber}
                            disabled={!canProcess || !stocked}
                            onChange={(event) =>
                              updateDraft(row.line.id, { serialNumber: event.target.value }, !row.isNonStockType)
                            }
                          />
                        </div>
                        <div className="doc-meta-cell">
                          <label className="doc-meta-label" htmlFor={`return-line-${index}-untraceable`}>
                            {t("sales-invoicing.untraceable-reason", "Untraceable reason")}
                          </label>
                          <Input
                            id={`return-line-${index}-untraceable`}
                            aria-label={t(
                              "sales-invoicing.untraceable-reason-for-product-sku",
                              "Untraceable reason for {productSku}",
                              { productSku: row.line.product_sku },
                            )}
                            autoComplete="off"
                            maxLength={255}
                            value={draft.untraceableReason}
                            disabled={!canProcess || !stocked}
                            placeholder={t("sales-invoicing.required-when-lot-serial-unknown", "Required when lot/serial unknown")}
                            onChange={(event) =>
                              updateDraft(
                                row.line.id,
                                { untraceableReason: event.target.value },
                                !row.isNonStockType,
                              )
                            }
                          />
                        </div>
                      </div>
                    </Panel>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label={t("sales-invoicing.rma-checks", "RMA checks")}>
          <Panel aria-labelledby="return-create-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="return-create-checks-title" meta={t("sales-invoicing.before-opening", "Before opening")} />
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
                {t(
                  "sales-invoicing.opening-the-rma-does-not-move-stock",
                  "Opening the RMA does not move stock or post a journal. Record the stock receipt and issue the credit note separately — both are required to complete the return.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit}
                data-testid="return-create-submit"
                onClick={() => void handleSubmit()}
              >
                {busy ? t("sales-invoicing.action-opening", "Opening…") : t("sales-invoicing.open-rma", "Open RMA")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
