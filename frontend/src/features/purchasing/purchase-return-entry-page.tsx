import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatQuantity } from "@/features/inventory/format";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import { locationsQueryOptions } from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import type { PurchaseInvoiceLineOut } from "./invoice-api";
import { invoiceStatusLabel, invoiceStatusTone } from "./invoice-constants";
import { purchaseInvoiceQueryOptions, purchaseInvoicesQueryOptions } from "./invoice-queries";
import type { PurchaseReturnLineRequest } from "./purchase-return-api";
import {
  createPurchaseReturnAndInvalidate,
  purchaseReturnQueryOptions,
  purchaseReturnsQueryOptions,
} from "./purchase-return-queries";
import { goodsReceiptQueryOptions, goodsReceiptsQueryOptions } from "./receiving-queries";
import { isPositiveQuantity } from "./schemas";

export interface PurchaseReturnEntryPageProps {
  /** Preset invoice from the invoice detail screen (`?purchaseInvoiceId=`). */
  presetPurchaseInvoiceId?: string;
  canCreate: boolean;
}

interface DraftLine {
  invoiceLineId: string;
  lineNumber: number;
  sku: string;
  description: string;
  uomCode: string;
  invoicedQty: string;
  invoiceUnitCost: string;
  defaultGrnLineId: string | null;
  quantity: string;
  grnLineId: string;
  grnTouched: boolean;
  locationId: string;
}

interface GrnLineOption {
  id: string;
  documentNumber: string;
  receiptDate: string;
  quantity: string;
  locationId: string | null;
  lotId: string | null;
  lotNumber: string | null;
}

interface ReturnCheck {
  label: string;
  value: string;
  ok: boolean;
}

function subtract(a: string, b: string): string {
  const trimmed = b.trim();
  const negated = trimmed.startsWith("-") ? trimmed.slice(1) : `-${trimmed}`;
  return addDecimalStrings(a, negated === "-0" ? "0" : negated);
}

/**
 * Purchase-return entry (feature 12): return goods against one posted
 * purchase invoice. Each line names its original GRN line and invoice
 * line (X-27) on the same PO line; quantities are capped client-side at
 * received/invoiced net of prior POSTED returns. Location defaults from
 * the GRN line (the server applies the same default when omitted);
 * lot defaults from the GRN line server-side. Posting issues stock OUT
 * and a debit note reducing AP/VAT, with any invoice-vs-receipt cost
 * difference to PPV. The AP cutoff preserves the document date and
 * flags late postings on the detail.
 */
export function PurchaseReturnEntryPage({
  presetPurchaseInvoiceId,
  canCreate,
}: PurchaseReturnEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [purchaseInvoiceId, setPurchaseInvoiceId] = useState(
    presetPurchaseInvoiceId ?? "",
  );
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [reference, setReference] = useState("");
  const [drafts, setDrafts] = useState<DraftLine[]>([]);
  const [touchedLocations, setTouchedLocations] = useState<Record<string, boolean>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const initializedRef = useRef<string | null>(null);

  const invoicesQuery = useQuery(purchaseInvoicesQueryOptions({ pageSize: 100 }));
  const returnableInvoices = useMemo(
    () => (invoicesQuery.data?.data ?? []).filter((row) => row.status !== "VOID"),
    [invoicesQuery.data?.data],
  );

  const invoiceQuery = useQuery(purchaseInvoiceQueryOptions(purchaseInvoiceId));
  const invoice = invoiceQuery.data?.data ?? null;

  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );

  // Posted GRNs for this invoice's PO (GRN-line options + defaults).
  const receiptsQuery = useQuery({
    ...goodsReceiptsQueryOptions({
      purchaseOrderId: invoice?.purchase_order_id || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(invoice),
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
  const receiptDetails = useMemo(
    () =>
      receiptDetailQueries
        .map((query) => query.data?.data)
        .filter((row): row is NonNullable<typeof row> => Boolean(row)),
    [receiptDetailQueries],
  );
  const grnOptionsByPoLine = useMemo(() => {
    const map = new Map<string, GrnLineOption[]>();
    for (const receipt of receiptDetails) {
      for (const line of receipt.lines) {
        if (!line.is_stock_line) continue;
        const existing = map.get(line.purchase_order_line_id) ?? [];
        existing.push({
          id: line.id,
          documentNumber: receipt.document_number,
          receiptDate: receipt.receipt_date,
          quantity: line.quantity,
          locationId: line.location_id,
          lotId: line.lot_id,
          lotNumber: line.lot_number,
        });
        map.set(line.purchase_order_line_id, existing);
      }
    }
    return map;
  }, [receiptDetails]);
  const grnOptionById = useMemo(() => {
    const map = new Map<string, GrnLineOption>();
    for (const options of grnOptionsByPoLine.values()) {
      for (const option of options) map.set(option.id, option);
    }
    return map;
  }, [grnOptionsByPoLine]);

  // Prior POSTED returns against this invoice cap the returnable qty.
  const priorReturnsQuery = useQuery({
    ...purchaseReturnsQueryOptions({
      purchaseInvoiceId: purchaseInvoiceId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(purchaseInvoiceId),
    retry: false,
  });
  const priorPostedReturnIds = useMemo(
    () =>
      (priorReturnsQuery.data?.data ?? [])
        .filter((row) => row.status === "POSTED")
        .map((row) => row.id),
    [priorReturnsQuery.data?.data],
  );
  const priorReturnDetailQueries = useQueries({
    queries: priorPostedReturnIds.map((id) => purchaseReturnQueryOptions(id)),
  });
  const returnedByGrnLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const query of priorReturnDetailQueries) {
      const detail = query.data?.data;
      if (!detail || detail.status !== "POSTED") continue;
      for (const line of detail.lines) {
        const key = line.goods_receipt_line_id;
        map.set(key, addDecimalStrings(map.get(key) ?? "0", line.quantity));
      }
    }
    return map;
  }, [priorReturnDetailQueries]);
  const returnedByInvoiceLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const query of priorReturnDetailQueries) {
      const detail = query.data?.data;
      if (!detail || detail.status !== "POSTED") continue;
      for (const line of detail.lines) {
        const key = line.purchase_invoice_line_id;
        map.set(key, addDecimalStrings(map.get(key) ?? "0", line.quantity));
      }
    }
    return map;
  }, [priorReturnDetailQueries]);

  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locations = useMemo(
    () =>
      (locationsQuery.data?.data ?? []).filter(
        (row) =>
          row.is_active &&
          (!invoice?.warehouse_id || row.warehouse_id === invoice.warehouse_id),
      ),
    [locationsQuery.data?.data, invoice],
  );
  const locationById = useMemo(
    () => new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  useEffect(() => {
    if (!invoice) return;
    if (initializedRef.current === invoice.id) return;
    initializedRef.current = invoice.id;
    setDrafts(
      invoice.lines.map((line: PurchaseInvoiceLineOut) => ({
        invoiceLineId: line.id,
        lineNumber: line.line_number,
        sku: line.product_sku,
        description: line.product_description,
        uomCode: line.uom_code,
        invoicedQty: line.quantity,
        invoiceUnitCost: line.unit_cost,
        defaultGrnLineId: line.goods_receipt_line_id,
        quantity: "",
        grnLineId: "",
        grnTouched: false,
        locationId: "",
      })),
    );
    setTouchedLocations({});
    setFormError(null);
  }, [invoice]);

  const effectiveGrnLineId = (draft: DraftLine): string =>
    draft.grnLineId ||
    (!draft.grnTouched ? (draft.defaultGrnLineId ?? "") : "");
  const effectiveGrnOption = (draft: DraftLine): GrnLineOption | undefined => {
    const id = effectiveGrnLineId(draft);
    return id ? grnOptionById.get(id) : undefined;
  };

  const effectiveLocationId = (draft: DraftLine): string =>
    draft.locationId ||
    (!touchedLocations[draft.invoiceLineId]
      ? (effectiveGrnOption(draft)?.locationId ?? "")
      : "");

  const returnableFor = (draft: DraftLine): string => {
    const grn = effectiveGrnOption(draft);
    const receivedLeft = grn
      ? subtract(grn.quantity, returnedByGrnLine.get(grn.id) ?? "0")
      : "0";
    const invoicedLeft = subtract(
      draft.invoicedQty,
      returnedByInvoiceLine.get(draft.invoiceLineId) ?? "0",
    );
    const min =
      compareDecimalStrings(receivedLeft, invoicedLeft) < 0
        ? receivedLeft
        : invoicedLeft;
    return compareDecimalStrings(min, "0") < 0 ? "0" : min;
  };

  const updateDraft = (index: number, patch: Partial<DraftLine>) => {
    setDrafts((current) =>
      current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)),
    );
  };

  const isEntered = (draft: DraftLine) => draft.quantity.trim() !== "";
  const enteredDrafts = drafts.filter(isEntered);

  const lineChecks = (draft: DraftLine) => {
    const cap = returnableFor(draft);
    const quantityOk =
      isPositiveQuantity(draft.quantity) &&
      compareDecimalStrings(draft.quantity.trim(), cap) <= 0 &&
      effectiveGrnLineId(draft) !== "";
    const locationOk = effectiveLocationId(draft) !== "";
    return { quantityOk, locationOk, cap };
  };

  const checks: ReturnCheck[] = [
    { label: t("common.permission", "Permission"), value: canCreate ? t("common.create", "Create") : t("common.denied", "Denied"), ok: canCreate },
    {
      label: t("purchasing.purchase-invoice", "Purchase invoice"),
      value: invoice
        ? invoice.status === "VOID"
          ? t("purchasing.void", "Void")
          : invoiceStatusLabel(invoice.status)
        : purchaseInvoiceId
          ? t("common.loading", "Loading")
          : t("common.not-set", "Not set"),
      ok: Boolean(invoice) && invoice?.status !== "VOID",
    },
    {
      label: t("common.document-date", "Document date"),
      value: documentDate ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: t("purchasing.lines-to-return", "Lines to return"),
      value: enteredDrafts.length > 0 ? t(
        "purchasing.entered-drafts-set",
        "{enteredDrafts} set",
        { enteredDrafts: enteredDrafts.length },
      ) : t("purchasing.none-set", "None set"),
      ok: enteredDrafts.length > 0,
    },
    {
      label: t("purchasing.quantities", "Quantities"),
      value:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk)
          ? t("purchasing.valid", "Valid")
          : t("purchasing.invalid", "Invalid"),
      ok:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk),
    },
    {
      label: t("purchasing.locations", "Locations"),
      value: enteredDrafts.every((draft) => lineChecks(draft).locationOk)
        ? t("common.set", "Set")
        : t("purchasing.missing", "Missing"),
      ok: enteredDrafts.every((draft) => lineChecks(draft).locationOk),
    },
  ];
  const canPost = checks.every((check) => check.ok) && !posting;

  const buildPayload = (): PurchaseReturnLineRequest[] =>
    enteredDrafts.map((draft) => {
      const grn = effectiveGrnOption(draft);
      const locationId = effectiveLocationId(draft);
      return {
        goods_receipt_line_id: effectiveGrnLineId(draft),
        purchase_invoice_line_id: draft.invoiceLineId,
        quantity: draft.quantity.trim(),
        ...(locationId ? { location_id: locationId } : {}),
        ...(grn?.lotId ? { lot_id: grn.lotId } : {}),
      };
    });

  const handlePost = async () => {
    if (!canPost) return;
    setFormError(null);
    setPosting(true);
    try {
      const created = await createPurchaseReturnAndInvalidate(queryClient, {
        lines: buildPayload(),
        ...(documentDate ? { document_date: documentDate } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      });
      showToast(t(
        "purchasing.purchase-return-posted-debit-note-issued",
        "Purchase return posted. Debit note issued.",
      ));
      void navigate({
        to: "/purchasing/purchase-returns/$purchaseReturnId",
        params: { purchaseReturnId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, t(
        "purchasing.the-purchase-return-could-not-be-posted",
        "The purchase return could not be posted.",
      )));
    } finally {
      setPosting(false);
    }
  };

  const supplier = invoice ? supplierById.get(invoice.supplier_id) : undefined;
  const previewQtyTotal = sumDecimalStrings(
    enteredDrafts.map((draft) => draft.quantity.trim()).filter(isPositiveQuantity),
  );

  return (
    <>
      <PageHeader
        documentRail
        title={t("purchasing.new-purchase-return", "New purchase return")}
        subtitle={t(
          "purchasing.posts-on-entry-stock-out-and-debit",
          "Posts on entry · Stock out and debit note commit together",
        )}
        breadcrumbs={[
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.purchase-returns", "Purchase returns"), to: "/purchasing/purchase-returns" },
          { label: t("purchasing.new-return", "New return") },
        ]}
        actions={
          <Link className="btn" to="/purchasing/purchase-returns">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="return-form-error">
          {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.purchasing-return-create-is-required-to-post",
            "purchasing:return:create is required to post a purchase return.",
          )}
        </div>
      ) : null}
      {invoice?.status === "VOID" ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.goods-cannot-be-returned-against-a-void",
            "Goods cannot be returned against a void purchase invoice.",
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="return-entry-meta-title">
        <PanelHead title={t("purchasing.purchase-return", "Purchase return")} id="return-entry-meta-title" meta={t("common.entry", "Entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-invoice">
              {t("purchasing.purchase-invoice-2", "Purchase invoice *")}
            </label>
            <Select
              id="return-invoice"
              aria-label={t("purchasing.purchase-invoice", "Purchase invoice")}
              value={purchaseInvoiceId}
              disabled={!canCreate}
              onChange={(event) => {
                initializedRef.current = null;
                setDrafts([]);
                setTouchedLocations({});
                setFormError(null);
                setPurchaseInvoiceId(event.target.value);
              }}
            >
              <option value="">
                {invoicesQuery.isPending ? t("purchasing.loading-invoices", "Loading invoices") : t("purchasing.select-purchase-invoice", "Select purchase invoice")}
              </option>
              {purchaseInvoiceId &&
              !returnableInvoices.some((row) => row.id === purchaseInvoiceId) &&
              invoice ? (
                <option value={invoice.id}>
                  {invoice.document_number} · {invoice.invoice_reference}
                </option>
              ) : null}
              {returnableInvoices.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.document_number} · {row.invoice_reference} ·{" "}
                  {formatMoneyGBP(row.grand_total)}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-document-date">
              {t("purchasing.document-date", "Document date *")}
            </label>
            <Input
              id="return-document-date"
              aria-label={t("purchasing.return-document-date", "Return document date")}
              type="date"
              value={documentDate}
              disabled={!canCreate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              {t(
                "purchasing.ap-cutoff-applies-on-posting-the-date",
                "AP cutoff applies on posting: the date is preserved; a late posting is flagged on the detail",
              )}
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="return-reference">
              {t("common.reference", "Reference")}
            </label>
            <Input
              id="return-reference"
              aria-label={t("purchasing.return-reference", "Return reference")}
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder={t("purchasing.e-g-rma-4471", "e.g. RMA-4471")}
              disabled={!canCreate}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("purchasing.supplier-invoice-2", "Supplier / invoice")}</span>
            <span className="doc-meta-value">
              {invoice
                ? `${supplier ? `${supplier.code} · ${supplier.name}` : "—"} · ${invoice.document_number} · ${invoiceStatusLabel(invoice.status)}`
                : "—"}
            </span>
            {invoice ? (
              <StatusPill tone={invoiceStatusTone(invoice.status)}>
                {invoiceStatusLabel(invoice.status)}
              </StatusPill>
            ) : null}
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="return-ap-cutoff-note">
            {t(
              "purchasing.one-purchase-invoice-per-return-in-v1",
              "One purchase invoice per return in V1. Posting issues stock out at the receipt location and cost, and issues a debit note that reduces AP and VAT input; any difference from the invoice cost posts to purchase price variance.",
            )}
          </p>
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="return-entry-lines-title">
            <PanelHead
              title={t("purchasing.return-lines", "Return lines")}
              id="return-entry-lines-title"
              meta={invoice ? t("common.count-lines", "{count} lines", { count: String(drafts.length).padStart(2, "0") }) : t("purchasing.no-invoice-selected", "No invoice selected")}
            />
            {invoiceQuery.isPending && purchaseInvoiceId ? (
              <div className="empty-state">
                <strong>{t("purchasing.loading-purchase-invoice", "Loading purchase invoice")}</strong>
                {t("purchasing.reading-the-invoice-lines", "Reading the invoice lines.")}
              </div>
            ) : invoiceQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    invoiceQuery.error,
                    t(
                      "purchasing.the-purchase-invoice-could-not-be-loaded-2",
                      "The purchase invoice could not be loaded.",
                    ),
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void invoiceQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : !invoice ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-purchase-invoice-selected", "No purchase invoice selected")}</strong>
                {t(
                  "purchasing.select-a-live-purchase-invoice-to-return",
                  "Select a live purchase invoice to return goods against its lines.",
                )}
              </div>
            ) : drafts.length === 0 ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-invoice-lines", "No invoice lines")}</strong>
                {t("purchasing.this-invoice-has-no-lines-to-return", "This invoice has no lines to return.")}
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    {t(
                      "purchasing.purchase-invoice-lines-with-received-invoiced-and",
                      "Purchase invoice lines with received, invoiced and still-returnable quantities, the goods receipt line to return against, the quantity to return and its location.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.sku", "SKU")}</th>
                      <th scope="col">{t("common.description", "Description")}</th>
                      <th scope="col" className="num">{t("common.invoiced", "Invoiced")}</th>
                      <th scope="col" className="num">{t("common.received", "Received")}</th>
                      <th scope="col" className="num">{t("purchasing.returnable", "Returnable")}</th>
                      <th scope="col">{t("purchasing.grn-line", "GRN line")}</th>
                      <th scope="col" className="num">{t("purchasing.return-qty", "Return qty")}</th>
                      <th scope="col">{t("purchasing.location-lot", "Location / lot")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drafts.map((draft, index) => {
                      const grnOptions =
                        grnOptionsByPoLine.get(
                          invoice.lines.find((row) => row.id === draft.invoiceLineId)
                            ?.purchase_order_line_id ?? "",
                        ) ?? [];
                      const selectedGrn = effectiveGrnOption(draft);
                      const cap = returnableFor(draft);
                      const capZero = compareDecimalStrings(cap, "0") <= 0;
                      const overCap =
                        isEntered(draft) &&
                        isPositiveQuantity(draft.quantity) &&
                        compareDecimalStrings(draft.quantity.trim(), cap) > 0;
                      const qtyInvalid =
                        isEntered(draft) &&
                        (!isPositiveQuantity(draft.quantity) ||
                          overCap ||
                          effectiveGrnLineId(draft) === "");
                      const effectiveLocation = effectiveLocationId(draft);
                      const locationLabel = effectiveLocation
                        ? (locationById.get(effectiveLocation)
                            ? `${locationById.get(effectiveLocation)?.code} · ${locationById.get(effectiveLocation)?.name ?? ""}`
                            : "—")
                        : "—";
                      return (
                        <tr key={draft.invoiceLineId}>
                          <td className="col-sku">
                            <span className="sku">{draft.sku}</span>
                          </td>
                          <td className="desc">
                            {draft.description}
                            <span className="cell-sub">
                              {draft.uomCode} · {t(
                                "purchasing.invoiced-at-invoice-unit-cost",
                                "Invoiced at {invoiceUnitCost}",
                                { invoiceUnitCost: formatMoneyGBP(draft.invoiceUnitCost) },
                              )}
                            </span>
                          </td>
                          <td className="num">{formatQuantity(draft.invoicedQty)}</td>
                          <td className="num">
                            {selectedGrn ? formatQuantity(selectedGrn.quantity) : "—"}
                          </td>
                          <td className="num" data-testid={`return-returnable-${index}`}>
                            {formatQuantity(cap)}
                          </td>
                          <td>
                            {grnOptions.length === 0 ? (
                              <span className="field-hint">
                                {!invoice.lines.find(
                                  (row) => row.id === draft.invoiceLineId,
                                )?.is_stock_line
                                  ? t("purchasing.no-stock-line-nothing-to-return", "No stock line — nothing to return")
                                  : t("purchasing.no-posted-grn-line-for-this-line", "No posted GRN line for this line")}
                              </span>
                            ) : (
                              <Select
                                id={`return-line-${index}-grn-line`}
                                aria-label={t(
                                  "purchasing.goods-receipt-line-for-sku-line-line-number",
                                  "Goods receipt line for {sku} (line {lineNumber})",
                                  { sku: draft.sku, lineNumber: draft.lineNumber },
                                )}
                                value={effectiveGrnLineId(draft)}
                                disabled={!canCreate}
                                onChange={(event) =>
                                  updateDraft(index, {
                                    grnLineId: event.target.value,
                                    grnTouched: true,
                                  })
                                }
                              >
                                <option value="">{t("purchasing.select-grn-line", "Select GRN line")}</option>
                                {grnOptions.map((option) => (
                                  <option key={option.id} value={option.id}>
                                    {option.documentNumber} ·{" "}
                                    {formatQuantity(option.quantity)} ·{" "}
                                    {option.receiptDate}
                                  </option>
                                ))}
                              </Select>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`return-line-${index}-quantity`}
                              aria-label={t(
                                "purchasing.return-quantity-for-sku-line-line-number",
                                "Return quantity for {sku} (line {lineNumber})",
                                { sku: draft.sku, lineNumber: draft.lineNumber },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.quantity}
                              autoComplete="off"
                              placeholder="0"
                              disabled={!canCreate || capZero || grnOptions.length === 0}
                              aria-invalid={qtyInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(index, { quantity: event.target.value })
                              }
                            />
                            {capZero && grnOptions.length > 0 ? (
                              <p className="field-hint">
                                {t("purchasing.nothing-left-to-return-on-this-line", "Nothing left to return on this line")}
                              </p>
                            ) : qtyInvalid && overCap ? (
                              <p className="field-error">
                                {t(
                                  "purchasing.above-returnable-cap-uom-code-received-invoiced-net",
                                  "Above returnable {cap} {uomCode} — received/invoiced net of prior returns",
                                  { cap: formatQuantity(cap), uomCode: draft.uomCode },
                                )}
                              </p>
                            ) : qtyInvalid ? (
                              <p className="field-error">
                                {t("purchasing.qty-must-be-0-and-a-grn", "Qty must be > 0 and a GRN line is required")}
                              </p>
                            ) : (
                              <p className="field-hint">
                                {t(
                                  "purchasing.returnable-cap-uom-code",
                                  "Returnable {cap} {uomCode}",
                                  { cap: formatQuantity(cap), uomCode: draft.uomCode },
                                )}
                              </p>
                            )}
                          </td>
                          <td>
                            {selectedGrn ? (
                              <>
                                <Select
                                  id={`return-line-${index}-location`}
                                  aria-label={t(
                                    "purchasing.location-for-sku-line-line-number",
                                    "Location for {sku} (line {lineNumber})",
                                    { sku: draft.sku, lineNumber: draft.lineNumber },
                                  )}
                                  value={effectiveLocation}
                                  disabled={!canCreate}
                                  aria-invalid={
                                    isEntered(draft) && effectiveLocation === ""
                                      ? true
                                      : undefined
                                  }
                                  onChange={(event) => {
                                    setTouchedLocations((current) => ({
                                      ...current,
                                      [draft.invoiceLineId]: true,
                                    }));
                                    updateDraft(index, {
                                      locationId: event.target.value,
                                    });
                                  }}
                                >
                                  <option value="">
                                    {locations.length === 0
                                      ? t("purchasing.no-locations-in-warehouse", "No locations in warehouse")
                                      : t("common.select-location", "Select location")}
                                  </option>
                                  {effectiveLocation &&
                                  !locations.some(
                                    (row) => row.id === effectiveLocation,
                                  ) ? (
                                    <option value={effectiveLocation}>
                                      {locationLabel}
                                    </option>
                                  ) : null}
                                  {locations.map((location) => (
                                    <option key={location.id} value={location.id}>
                                      {location.code}
                                      {location.name ? ` · ${location.name}` : ""}
                                    </option>
                                  ))}
                                </Select>
                                <p
                                  className="field-hint"
                                  data-testid={`return-line-${index}-lot`}
                                >
                                  {selectedGrn.lotNumber
                                    ? t(
                                      "purchasing.lot-lot-number-from-grn",
                                      "Lot {lotNumber} (from GRN)",
                                      { lotNumber: selectedGrn.lotNumber },
                                    )
                                    : t("purchasing.no-lot-on-grn-line", "No lot on GRN line")}
                                </p>
                              </>
                            ) : (
                              "—"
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
        </div>

        <aside className="rail" aria-label={t("purchasing.purchase-return-checks", "Purchase return checks")}>
          <Panel aria-labelledby="return-entry-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="return-entry-checks-title" meta={t("common.before-posting", "Before posting")} />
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
              <p className="checks-note" data-testid="return-preview-qty">
                {t(
                  "purchasing.returning-preview-qty-total-unit-s-posting-issues-stock",
                  "Returning {previewQtyTotal} unit(s). Posting issues stock out and a debit note in one transaction. A posted return cannot be edited — use reverse to correct it.",
                  { previewQtyTotal: formatQuantity(previewQtyTotal) },
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPost}
                onClick={() => void handlePost()}
              >
                {posting ? t("common.action-posting", "Posting…") : t("purchasing.post-return", "Post return")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
