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
  compareDecimalStrings,
  formatMoneyGBP,
  normalizeDecimalText,
  todayISODate,
} from "@/features/ledger/format";
import { accountingSettingsQueryOptions, effectiveAccountQueryOptions } from "@/features/ledger/queries";
import { uomsQueryOptions } from "@/features/master-data/queries";
import { ApiError } from "@/lib/api/client";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import { isStockTypeCode, statusLabel, statusTone } from "./constants";
import { INVOICEABLE_PO_STATUSES } from "./invoice-constants";
import type {
  PurchaseChargeOverrideRequest,
  PurchaseInvoiceCreateInput,
} from "./invoice-api";
import {
  createPurchaseInvoiceAndInvalidate,
  purchaseInvoiceQueryOptions,
  purchaseInvoicesQueryOptions,
} from "./invoice-queries";
import {
  expectedInvoiceUnitCost,
  priceVarianceBeyondTolerance,
  remainingInvoiceableQuantity,
} from "./invoice-schemas";
import { expectedReceiptUnitCost } from "./receiving-schemas";
import {
  goodsReceiptQueryOptions,
  goodsReceiptsQueryOptions,
} from "./receiving-queries";
import { hasTooManyDecimalPlaces, isPositiveQuantity, isValidUnitCost } from "./schemas";
import { purchaseOrderQueryOptions, purchaseOrdersQueryOptions } from "./queries";
import type { PurchaseOrderLineOut } from "./api";

export interface PurchaseInvoiceEntryPageProps {
  /** Preset PO from the PO detail screen (`?purchaseOrderId=`). */
  presetPurchaseOrderId?: string;
  canCreate: boolean;
  /** `accounting:determination:view` — enables the expense-account preview. */
  canViewDetermination?: boolean;
}

interface DraftLine {
  poLineId: string;
  lineNumber: number;
  productId: string;
  sku: string;
  description: string;
  productTypeCode: string;
  uomCode: string;
  isStock: boolean;
  ordered: string;
  received: string;
  closed: string;
  invoiced: string;
  cap: string;
  quantity: string;
  unitCost: string;
  costTouched: boolean;
  goodsReceiptLineId: string;
  grnTouched: boolean;
}

function draftFromPoLine(line: PurchaseOrderLineOut): DraftLine {
  return {
    poLineId: line.id,
    lineNumber: line.line_number,
    productId: line.product_id,
    sku: line.product_sku,
    description: line.product_description,
    productTypeCode: line.product_type_code,
    uomCode: line.uom_code,
    isStock: isStockTypeCode(line.product_type_code),
    ordered: line.quantity,
    received: line.quantity_received,
    closed: line.quantity_closed,
    invoiced: line.quantity_invoiced ?? "0",
    cap: remainingInvoiceableQuantity(line),
    quantity: "",
    unitCost: expectedReceiptUnitCost(line),
    costTouched: false,
    goodsReceiptLineId: "",
    grnTouched: false,
  };
}

interface GrnLineOption {
  id: string;
  documentNumber: string;
  receiptDate: string;
  quantity: string;
  unitCost: string;
}

interface ChargeCandidate {
  key: string;
  definitionLabel: string;
  sourceLabel: string;
  amount: string;
  vatRatePct: string | null;
  sourceChargeId: string | null;
  sourceReceiptChargeId: string | null;
}

interface InvoiceCheck {
  label: string;
  value: string;
  ok: boolean;
}

/**
 * Purchase-invoice entry (feature 11, transactional-document pattern):
 * pick a Confirmed/Partially Received/Received PO, invoice against its
 * lines. Stock lines need a posted GRN line and a 40/50 PO; non-stock
 * lines invoice from 30 Confirmed with no GRN line and show the resolved
 * purchase-expense account. Quantities are capped client-side at
 * received/ordered minus already invoiced; a different unit cost only
 * raises a price-variance hint against the company tolerance.
 */
export function PurchaseInvoiceEntryPage({
  presetPurchaseOrderId,
  canCreate,
  canViewDetermination = false,
}: PurchaseInvoiceEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [purchaseOrderId, setPurchaseOrderId] = useState(presetPurchaseOrderId ?? "");
  const [invoiceReference, setInvoiceReference] = useState("");
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [drafts, setDrafts] = useState<DraftLine[]>([]);
  const [chargeEdits, setChargeEdits] = useState<
    Record<string, { amount: string; reason: string }>
  >({});
  const [formError, setFormError] = useState<string | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const initializedRef = useRef<string | null>(null);

  // PO picker: Confirmed (30), Partially Received (40) and Received (50).
  const confirmedQuery = useQuery(purchaseOrdersQueryOptions({ status: 30, pageSize: 100 }));
  const partialQuery = useQuery(purchaseOrdersQueryOptions({ status: 40, pageSize: 100 }));
  const receivedQuery = useQuery(purchaseOrdersQueryOptions({ status: 50, pageSize: 100 }));
  const invoiceablePos = useMemo(() => {
    const seen = new Set<string>();
    const rows = [
      ...(confirmedQuery.data?.data ?? []),
      ...(partialQuery.data?.data ?? []),
      ...(receivedQuery.data?.data ?? []),
    ];
    return rows.filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
  }, [confirmedQuery.data?.data, partialQuery.data?.data, receivedQuery.data?.data]);

  const poQuery = useQuery(purchaseOrderQueryOptions(purchaseOrderId));
  const poDetail = poQuery.data?.data ?? null;
  const poStatus = poDetail?.status ?? null;

  // Posted GRNs for this PO (stock lines pick one of their GRN lines).
  const receiptsQuery = useQuery({
    ...goodsReceiptsQueryOptions({
      purchaseOrderId: purchaseOrderId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(purchaseOrderId),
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
          unitCost: line.unit_cost,
        });
        map.set(line.purchase_order_line_id, existing);
      }
    }
    return map;
  }, [receiptDetails]);

  // Charges already copied onto a live invoice for this PO are not copied
  // again (order charges bill once; receipt charges bill from their GRN).
  const existingInvoicesQuery = useQuery({
    ...purchaseInvoicesQueryOptions({
      purchaseOrderId: purchaseOrderId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(purchaseOrderId),
    retry: false,
  });
  const liveInvoiceIds = useMemo(
    () =>
      (existingInvoicesQuery.data?.data ?? [])
        .filter((row) => row.status !== "VOID")
        .map((row) => row.id),
    [existingInvoicesQuery.data?.data],
  );
  const existingInvoiceQueries = useQueries({
    queries: liveInvoiceIds.map((id) => purchaseInvoiceQueryOptions(id)),
  });
  const copiedChargeIds = useMemo(() => {
    const poIds = new Set<string>();
    const receiptIds = new Set<string>();
    for (const query of existingInvoiceQueries) {
      const invoice = query.data?.data;
      if (!invoice || invoice.status === "VOID") continue;
      for (const charge of invoice.charges) {
        const poSource =
          charge.source_purchase_order_charge_id ?? charge.source_charge_id;
        if (poSource) poIds.add(poSource);
        if (charge.source_receipt_charge_id) {
          receiptIds.add(charge.source_receipt_charge_id);
        }
      }
    }
    return { poIds, receiptIds };
  }, [existingInvoiceQueries]);

  const chargeCandidates = useMemo<ChargeCandidate[]>(() => {
    if (!poDetail) return [];
    const candidates: ChargeCandidate[] = [];
    for (const charge of poDetail.charges) {
      if (charge.applies_per !== "ORDER") continue;
      if (copiedChargeIds.poIds.has(charge.id)) continue;
      candidates.push({
        key: `order:${charge.id}`,
        definitionLabel: `${charge.definition_code}${charge.definition_name ? ` · ${charge.definition_name}` : ""}`,
        sourceLabel: t("purchasing.from-purchase-order-order-charge", "From purchase order · Order charge"),
        amount: charge.effective_amount,
        vatRatePct: charge.vat_rate_pct,
        sourceChargeId: charge.id,
        sourceReceiptChargeId: null,
      });
    }
    for (const receipt of receiptDetails) {
      for (const charge of receipt.charges) {
        if (copiedChargeIds.receiptIds.has(charge.id)) continue;
        candidates.push({
          key: `receipt:${charge.id}`,
          definitionLabel: `${charge.definition_code}${charge.definition_name ? ` · ${charge.definition_name}` : ""}`,
          sourceLabel: t(
            "purchasing.from-document-number-receipt-charge",
            "From {documentNumber} · Receipt charge",
            { documentNumber: receipt.document_number },
          ),
          amount: charge.effective_amount,
          vatRatePct: charge.vat_rate_pct,
          sourceChargeId: null,
          sourceReceiptChargeId: charge.id,
        });
      }
    }
    return candidates;
  }, [copiedChargeIds, poDetail, receiptDetails]);

  // Company price tolerance (Finance settings singleton). Display-only:
  // users without the settings permission simply do not see a headroom %;
  // the server still applies its configured tolerance.
  const settingsQuery = useQuery({
    ...accountingSettingsQueryOptions(),
    retry: false,
  });
  const tolerancePercent = settingsQuery.data?.invoice_price_tolerance_percent ?? "0";

  // UoM precision (EA 0dp, KG 3dp, ...) for inline quantity validation,
  // reusing the master-data UoM list. While loading or unavailable the
  // map is empty and precision checks pass, leaving the generic <=4dp
  // validators in charge — never block on missing lookup data.
  const uomsQuery = useQuery({
    ...uomsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const precisionByUomCode = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of uomsQuery.data?.data ?? []) {
      map.set(row.code.toUpperCase(), row.precision);
    }
    return map;
  }, [uomsQuery.data?.data]);
  const precisionForUom = (uomCode: string): number | undefined =>
    precisionByUomCode.get(uomCode.toUpperCase());

  // Build one draft per PO line whenever a new PO detail loads.
  useEffect(() => {
    if (!poDetail) return;
    if (initializedRef.current === poDetail.id) return;
    initializedRef.current = poDetail.id;
    setDrafts(poDetail.lines.map(draftFromPoLine));
    setChargeEdits({});
    setFormError(null);
    setReferenceError(null);
  }, [poDetail]);

  // Effective GRN line / unit cost are derived during render (the GRN
  // entry effective-location pattern): untouched stock lines default to
  // their first posted GRN line and that line's receipt cost; picking a
  // GRN line or typing a cost takes over from the default.
  const effectiveGrnLineId = (draft: DraftLine): string =>
    draft.goodsReceiptLineId ||
    (!draft.grnTouched ? (grnOptionsByPoLine.get(draft.poLineId)?.[0]?.id ?? "") : "");
  const effectiveGrnOption = (draft: DraftLine): GrnLineOption | undefined => {
    const id = effectiveGrnLineId(draft);
    return id
      ? grnOptionsByPoLine.get(draft.poLineId)?.find((option) => option.id === id)
      : undefined;
  };
  const effectiveUnitCost = (draft: DraftLine): string =>
    draft.costTouched
      ? draft.unitCost
      : (effectiveGrnOption(draft)?.unitCost ?? draft.unitCost);

  // Resolved purchase-expense account per non-stock product (06A).
  const nonStockProductIds = useMemo(() => {
    const ids = new Set<string>();
    for (const draft of drafts) {
      if (!draft.isStock) ids.add(draft.productId);
    }
    return [...ids];
  }, [drafts]);
  const expenseQueries = useQueries({
    queries: nonStockProductIds.map((productId) =>
      effectiveAccountQueryOptions(
        {
          role: "PURCHASE_EXPENSE",
          transactionType: "PURCHASE_INVOICE",
          warehouseId: poDetail?.warehouse_id ?? undefined,
          productId,
          supplierId: poDetail?.supplier_id ?? undefined,
          onDate: documentDate || undefined,
        },
        canViewDetermination && Boolean(poDetail),
      ),
    ),
  });
  const expenseByProduct = useMemo(() => {
    const map = new Map<string, (typeof expenseQueries)[number]>();
    nonStockProductIds.forEach((productId, index) => {
      const query = expenseQueries[index];
      if (query) map.set(productId, query);
    });
    return map;
  }, [expenseQueries, nonStockProductIds]);

  const updateDraft = (index: number, patch: Partial<DraftLine>) => {
    setDrafts((current) =>
      current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)),
    );
  };

  const isEntered = (draft: DraftLine) => draft.quantity.trim() !== "";

  const lineEligible = (draft: DraftLine): boolean => {
    if (!draft.isStock) return poStatus === 30 || poStatus === 40 || poStatus === 50;
    return poStatus === 40 || poStatus === 50;
  };

  const lineChecks = (draft: DraftLine) => {
    const quantityOk =
      isPositiveQuantity(draft.quantity) &&
      !hasTooManyDecimalPlaces(draft.quantity, precisionForUom(draft.uomCode)) &&
      compareDecimalStrings(normalizeDecimalText(draft.quantity), draft.cap) <= 0 &&
      lineEligible(draft) &&
      (!draft.isStock || effectiveGrnLineId(draft) !== "");
    const costOk = isValidUnitCost(effectiveUnitCost(draft));
    return { quantityOk, costOk };
  };

  const enteredDrafts = drafts.filter(isEntered);

  const activeOverrides = chargeCandidates.filter(
    (candidate) => (chargeEdits[candidate.key]?.amount.trim() ?? "") !== "",
  );
  const chargeOverridesOk = activeOverrides.every((candidate) => {
    const edit = chargeEdits[candidate.key];
    return (
      Boolean(edit) &&
      isValidUnitCost(edit?.amount ?? "") &&
      (edit?.reason.trim() ?? "") !== ""
    );
  });

  const checks: InvoiceCheck[] = [
    { label: t("common.permission", "Permission"), value: canCreate ? t("common.create", "Create") : t("common.denied", "Denied"), ok: canCreate },
    {
      label: t("common.purchase-order", "Purchase order"),
      value: poDetail
        ? INVOICEABLE_PO_STATUSES.includes(poDetail.status)
          ? statusLabel(poDetail.status)
          : t("purchasing.not-invoiceable", "Not invoiceable")
        : purchaseOrderId
          ? t("common.loading", "Loading")
          : t("common.not-set", "Not set"),
      ok: Boolean(poDetail) && INVOICEABLE_PO_STATUSES.includes(poDetail?.status ?? 0),
    },
    {
      label: t("purchasing.supplier-reference", "Supplier reference"),
      value: invoiceReference.trim() ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: invoiceReference.trim() !== "" && invoiceReference.trim().length <= 100,
    },
    {
      label: t("common.document-date", "Document date"),
      value: documentDate ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: t("purchasing.lines-to-invoice", "Lines to invoice"),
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
      label: t("purchasing.unit-costs", "Unit costs"),
      value: enteredDrafts.every((draft) => lineChecks(draft).costOk) ? t("purchasing.valid", "Valid") : t("purchasing.invalid", "Invalid"),
      ok: enteredDrafts.every((draft) => lineChecks(draft).costOk),
    },
    {
      label: t("purchasing.charge-overrides", "Charge overrides"),
      value: chargeOverridesOk ? t("purchasing.reason-set", "Reason set") : t("common.reason-required", "Reason required"),
      ok: chargeOverridesOk,
    },
  ];
  const canPost = checks.every((check) => check.ok) && !posting;

  const buildPayload = (): PurchaseInvoiceCreateInput => {
    const lines = enteredDrafts.map((draft) => ({
      purchase_order_line_id: draft.poLineId,
      ...(draft.isStock
        ? { goods_receipt_line_id: effectiveGrnLineId(draft) }
        : {}),
      quantity: normalizeDecimalText(draft.quantity),
      unit_cost: normalizeDecimalText(effectiveUnitCost(draft)),
    }));
    const charge_overrides: PurchaseChargeOverrideRequest[] = activeOverrides.map(
      (candidate) => {
        const edit = chargeEdits[candidate.key];
        return {
          ...(candidate.sourceReceiptChargeId
            ? { source_receipt_charge_id: candidate.sourceReceiptChargeId }
            : { source_charge_id: candidate.sourceChargeId }),
          override_amount: normalizeDecimalText(edit?.amount ?? ""),
          override_reason: edit?.reason.trim() ?? "",
        };
      },
    );
    return {
      purchase_order_id: purchaseOrderId,
      invoice_reference: invoiceReference.trim(),
      ...(documentDate ? { document_date: documentDate } : {}),
      lines,
      ...(charge_overrides.length > 0 ? { charge_overrides } : {}),
    };
  };

  const handlePost = async () => {
    if (!canPost || !poDetail) return;
    setFormError(null);
    setReferenceError(null);
    setPosting(true);
    try {
      const created = await createPurchaseInvoiceAndInvalidate(queryClient, buildPayload());
      showToast(
        created.data.match_result === "PRICE_VARIANCE"
          ? t(
            "purchasing.purchase-invoice-recorded-price-variance-flagged",
            "Purchase invoice recorded. Price variance flagged.",
          )
          : t("purchasing.purchase-invoice-recorded", "Purchase invoice recorded."),
      );
      void navigate({
        to: "/purchasing/purchase-invoices/$purchaseInvoiceId",
        params: { purchaseInvoiceId: created.data.id },
      });
    } catch (error) {
      const message = apiErrorMessage(error, t(
        "purchasing.the-purchase-invoice-could-not-be-recorded",
        "The purchase invoice could not be recorded.",
      ));
      setFormError(message);
      if (error instanceof ApiError && error.status === 409) {
        setReferenceError(message);
      }
    } finally {
      setPosting(false);
    }
  };

  const poNotInvoiceable =
    poDetail !== null && !INVOICEABLE_PO_STATUSES.includes(poDetail.status);

  return (
    <>
      <PageHeader
        documentRail
        title={t("purchasing.new-purchase-invoice", "New purchase invoice")}
        subtitle={t(
          "purchasing.records-on-entry-grni-vat-ppv-and",
          "Records on entry · GRNI, VAT, PPV and AP post together",
        )}
        breadcrumbs={[
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.purchase-invoices", "Purchase invoices"), to: "/purchasing/purchase-invoices" },
          { label: t("purchasing.new-invoice", "New invoice") },
        ]}
        actions={
          <Link className="btn" to="/purchasing/purchase-invoices">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="invoice-form-error">
          {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.purchasing-invoice-create-is-required-to-record",
            "purchasing:invoice:create is required to record a purchase invoice.",
          )}
        </div>
      ) : null}
      {poNotInvoiceable ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.an-invoice-can-only-be-recorded-against",
            "An invoice can only be recorded against a confirmed, partly received or received purchase order. This order is {status}. Stock lines also need receipt to have started (partly received or received).",
            { status: poDetail ? statusLabel(poDetail.status) : "" },
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="invoice-entry-meta-title">
        <PanelHead title={t("purchasing.supplier-invoice", "Supplier invoice")} id="invoice-entry-meta-title" meta={t("common.entry", "Entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-po">
              {t("purchasing.purchase-order", "Purchase order *")}
            </label>
            <Select
              id="invoice-po"
              aria-label={t("common.purchase-order", "Purchase order")}
              value={purchaseOrderId}
              onChange={(event) => {
                initializedRef.current = null;
                setDrafts([]);
                setChargeEdits({});
                setFormError(null);
                setReferenceError(null);
                setPurchaseOrderId(event.target.value);
              }}
            >
              <option value="">
                {confirmedQuery.isPending || partialQuery.isPending || receivedQuery.isPending
                  ? t("purchasing.loading-purchase-orders", "Loading purchase orders")
                  : t("purchasing.select-purchase-order", "Select purchase order")}
              </option>
              {purchaseOrderId &&
              !invoiceablePos.some((row) => row.id === purchaseOrderId) &&
              poDetail ? (
                <option value={poDetail.id}>
                  {poDetail.document_number} ·{" "}
                  {poDetail.supplier_name ?? poDetail.supplier_code ?? ""}
                </option>
              ) : null}
              {invoiceablePos.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"} ·{" "}
                  {po.warehouse_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-reference">
              {t("purchasing.supplier-invoice-reference", "Supplier invoice reference *")}
            </label>
            <Input
              id="invoice-reference"
              aria-label={t("purchasing.supplier-invoice-reference-2", "Supplier invoice reference")}
              autoComplete="off"
              maxLength={100}
              value={invoiceReference}
              placeholder={t("purchasing.e-g-inv-8841", "e.g. INV-8841")}
              aria-invalid={referenceError ? true : undefined}
              onChange={(event) => {
                setInvoiceReference(event.target.value);
                setReferenceError(null);
              }}
            />
            {referenceError ? (
              <p className="field-error" data-testid="invoice-reference-error">
                {referenceError}
              </p>
            ) : (
              <p className="field-hint">{t(
                "purchasing.unique-per-supplier-voided-references-can-be",
                "Unique per supplier · Voided references can be reissued",
              )}</p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-document-date">
              {t("purchasing.document-date-tax-point", "Document date (tax point) *")}
            </label>
            <Input
              id="invoice-document-date"
              aria-label={t("common.document-date", "Document date")}
              type="date"
              value={documentDate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("purchasing.supplier-warehouse", "Supplier / warehouse")}</span>
            <span className="doc-meta-value">
              {poDetail
                ? `${poDetail.supplier_name ?? poDetail.supplier_code ?? "—"} · ${poDetail.warehouse_code ?? "—"}`
                : "—"}
            </span>
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="invoice-tolerance-hint">
            {settingsQuery.isPending
              ? t(
                "purchasing.invoice-price-tolerance-loading-company-settings",
                "Invoice price tolerance: loading company settings…",
              )
              : settingsQuery.isError
                ? t(
                  "purchasing.invoice-price-tolerance-unavailable-without-settings-access",
                  "Invoice price tolerance unavailable without settings access — the server applies the configured tolerance; a cost beyond it flags price variance without blocking.",
                )
                : t(
                  "purchasing.invoice-price-tolerance-tolerance-percent-of-the-expected",
                  "Invoice price tolerance: {tolerancePercent}% of the expected cost (company settings). A cost beyond it flags price variance on the invoice — flagged, not blocked.",
                  { tolerancePercent: formatQuantity(tolerancePercent) },
                )}
          </p>
          <p className="doc-summary-note" data-testid="invoice-accounting-note">
            {t(
              "purchasing.the-accounting-date-is-set-on-posting",
              "The accounting date is set on posting from the AP cutoff. The document date above is preserved as the tax point; if its period has closed for AP, the invoice posts in the current open period and is flagged late on the detail.",
            )}
          </p>
          {poDetail ? (
            <p className="doc-summary-note">
              {t("purchasing.order-status", "Order status:")}{" "}
              <StatusPill tone={statusTone(poDetail.status)} done={poDetail.status === 50}>
                {statusLabel(poDetail.status)}
              </StatusPill>
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="invoice-entry-lines-title">
            <PanelHead
              title={t("purchasing.invoice-lines", "Invoice lines")}
              id="invoice-entry-lines-title"
              meta={poDetail ? t("common.count-lines", "{count} lines", { count: String(drafts.length).padStart(2, "0") }) : t("purchasing.no-order-selected", "No order selected")}
            />
            {poQuery.isPending && purchaseOrderId ? (
              <div className="empty-state">
                <strong>{t("purchasing.loading-purchase-order", "Loading purchase order")}</strong>
                {t("purchasing.reading-the-order-lines", "Reading the order lines.")}
              </div>
            ) : poQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(poQuery.error, t(
                    "purchasing.the-purchase-order-could-not-be-loaded",
                    "The purchase order could not be loaded.",
                  ))}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void poQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : !poDetail ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-purchase-order-selected", "No purchase order selected")}</strong>
                {t(
                  "purchasing.select-a-confirmed-partly-received-or-received",
                  "Select a confirmed, partly received or received order to invoice against its lines.",
                )}
              </div>
            ) : drafts.length === 0 ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-order-lines", "No order lines")}</strong>
                {t("purchasing.this-order-has-no-lines-to-invoice", "This order has no lines to invoice.")}
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table invoice-lines-table">
                  <caption className="sr-only">
                    {t(
                      "purchasing.purchase-order-lines-with-received-and-invoiced",
                      "Purchase order lines with received and invoiced quantities, the quantity to invoice now and the invoiced unit cost.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.sku", "SKU")}</th>
                      <th scope="col">{t("common.description", "Description")}</th>
                      <th scope="col" className="num">{t("common.ordered", "Ordered")}</th>
                      <th scope="col" className="num">{t("common.received", "Received")}</th>
                      <th scope="col" className="num">{t("common.closed", "Closed")}</th>
                      <th scope="col" className="num">{t("common.invoiced", "Invoiced")}</th>
                      <th scope="col" className="num">{t("purchasing.remaining", "Remaining")}</th>
                      <th scope="col">{t("purchasing.grn-line-expense-account", "GRN line / expense account")}</th>
                      <th scope="col" className="num">{t("purchasing.invoice-qty", "Invoice qty")}</th>
                      <th scope="col" className="num">{t("common.unit-cost", "Unit cost")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drafts.map((draft, index) => {
                      const poLine = poDetail.lines.find((row) => row.id === draft.poLineId);
                      const eligible = lineEligible(draft);
                      const stockBlocked = draft.isStock && !eligible;
                      const capZero = draft.cap === "0" || draft.cap === "0.0000";
                      const overCap =
                        isEntered(draft) &&
                        isPositiveQuantity(draft.quantity) &&
                        compareDecimalStrings(
                          normalizeDecimalText(draft.quantity),
                          draft.cap,
                        ) > 0;
                      const uomPrecision = precisionForUom(draft.uomCode);
                      const precisionExceeded =
                        isEntered(draft) &&
                        hasTooManyDecimalPlaces(draft.quantity, uomPrecision);
                      const qtyInvalid =
                        isEntered(draft) &&
                        (!isPositiveQuantity(draft.quantity) ||
                          overCap ||
                          precisionExceeded ||
                          !eligible);
                      const selectedGrn = effectiveGrnOption(draft);
                      const shownUnitCost = effectiveUnitCost(draft);
                      const expected = poLine
                        ? expectedInvoiceUnitCost(poLine, selectedGrn?.unitCost)
                        : null;
                      const costInvalid =
                        isEntered(draft) && !isValidUnitCost(shownUnitCost);
                      const priceVariance =
                        isEntered(draft) &&
                        expected !== null &&
                        isValidUnitCost(shownUnitCost) &&
                        priceVarianceBeyondTolerance(
                          expected,
                          shownUnitCost,
                          tolerancePercent,
                        );
                      const grnOptions = grnOptionsByPoLine.get(draft.poLineId) ?? [];
                      const expenseQuery = expenseByProduct.get(draft.productId);
                      let expenseLabel = "—";
                      if (!draft.isStock) {
                        if (!canViewDetermination) {
                          expenseLabel = t("purchasing.resolved-by-determination-on-posting", "Resolved by determination on posting");
                        } else if (expenseQuery?.isPending) {
                          expenseLabel = t("common.loading-2", "Loading…");
                        } else if (expenseQuery?.isError) {
                          expenseLabel = t("purchasing.resolved-on-posting", "Resolved on posting");
                        } else if (expenseQuery?.data?.code) {
                          expenseLabel = `${expenseQuery.data.code} · ${expenseQuery.data.name ?? ""}`;
                        } else {
                          expenseLabel = t("common.not-set", "Not set");
                        }
                      }
                      const qtyDisabled = stockBlocked || capZero || !canCreate;
                      return (
                        <tr key={draft.poLineId}>
                          <td className="col-sku">
                            <span className="sku">{draft.sku}</span>
                          </td>
                          <td className="desc">
                            {draft.description}
                            <span className="cell-sub">
                              {draft.uomCode}
                              {draft.isStock ? "" : ` · ${t("purchasing.no-stock-line", "No stock line")}`}
                            </span>
                          </td>
                          <td className="num">{formatQuantity(draft.ordered)}</td>
                          <td className="num">{formatQuantity(draft.received)}</td>
                          <td className="num">{formatQuantity(draft.closed)}</td>
                          <td className="num">{formatQuantity(draft.invoiced)}</td>
                          <td className="num">{formatQuantity(draft.cap)}</td>
                          <td>
                            {draft.isStock ? (
                              stockBlocked ? (
                                <span className="field-hint">
                                  {t(
                                    "purchasing.needs-receipt-first-available-once-partly-received",
                                    "Needs receipt first — available once partly received",
                                  )}
                                </span>
                              ) : grnOptions.length === 0 ? (
                                <span className="field-hint">
                                  {t("purchasing.no-posted-grn-line-for-this-line", "No posted GRN line for this line")}
                                </span>
                              ) : (
                                <Select
                                  id={`invoice-line-${index}-grn-line`}
                                  aria-label={t(
                                    "purchasing.goods-receipt-line-for-sku-line-line-number",
                                    "Goods receipt line for {sku} (line {lineNumber})",
                                    { sku: draft.sku, lineNumber: draft.lineNumber },
                                  )}
                                  value={effectiveGrnLineId(draft)}
                                  onChange={(event) =>
                                    updateDraft(index, {
                                      goodsReceiptLineId: event.target.value,
                                      grnTouched: true,
                                    })
                                  }
                                >
                                  <option value="">{t("purchasing.select-grn-line", "Select GRN line")}</option>
                                  {grnOptions.map((option) => (
                                    <option key={option.id} value={option.id}>
                                      {option.documentNumber} ·{" "}
                                      {formatQuantity(option.quantity)} ·{" "}
                                      {formatMoneyGBP(option.unitCost)}
                                    </option>
                                  ))}
                                </Select>
                              )
                            ) : (
                              <span data-testid={`invoice-expense-account-${index}`}>
                                {expenseLabel}
                              </span>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`invoice-line-${index}-quantity`}
                              aria-label={t(
                                "purchasing.invoice-quantity-for-sku-line-line-number",
                                "Invoice quantity for {sku} (line {lineNumber})",
                                { sku: draft.sku, lineNumber: draft.lineNumber },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.quantity}
                              autoComplete="off"
                              placeholder="0"
                              disabled={qtyDisabled}
                              aria-invalid={qtyInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(index, { quantity: event.target.value })
                              }
                              onBlur={(event) => {
                                const normalized = normalizeDecimalText(
                                  event.target.value,
                                );
                                if (normalized !== event.target.value) {
                                  updateDraft(index, { quantity: normalized });
                                }
                              }}
                            />
                            {stockBlocked ? (
                              <p className="field-hint">
                                {t(
                                  "purchasing.stock-lines-can-only-be-invoiced-once",
                                  "Stock lines can only be invoiced once receipt has started",
                                )}
                              </p>
                            ) : capZero && !draft.isStock ? (
                              <p className="field-hint">
                                {t("purchasing.nothing-left-to-invoice-on-this-line", "Nothing left to invoice on this line")}
                              </p>
                            ) : capZero ? (
                              <p className="field-hint">
                                {t("purchasing.received-quantity-is-fully-invoiced", "Received quantity is fully invoiced")}
                              </p>
                            ) : precisionExceeded ? (
                              <p
                                className="field-error"
                                data-testid={`invoice-quantity-precision-error-${index}`}
                              >
                                {t(
                                  "purchasing.quantity-for-uom-code-allows-uom-precision-decimal-places",
                                  "Quantity for {uomCode} allows {uomPrecision} decimal places",
                                  { uomCode: draft.uomCode, uomPrecision },
                                )}
                              </p>
                            ) : qtyInvalid && overCap ? (
                              <p className="field-error">
                                {draft.isStock ? t(
                                  "purchasing.above-remaining-cap-uom-code-quantity-above-received",
                                  "Above remaining {cap} {uomCode} — quantity above received is rejected",
                                  { cap: formatQuantity(draft.cap), uomCode: draft.uomCode },
                                ) : t(
                                  "purchasing.above-remaining-cap-uom-code-quantity-above-ordered",
                                  "Above remaining {cap} {uomCode} — quantity above ordered is rejected",
                                  { cap: formatQuantity(draft.cap), uomCode: draft.uomCode },
                                )}
                              </p>
                            ) : qtyInvalid ? (
                              <p className="field-error">{t("common.qty-must-be-0", "Qty must be > 0")}</p>
                            ) : (
                              <p className="field-hint">
                                {t(
                                  "purchasing.remaining-cap-uom-code",
                                  "Remaining {cap} {uomCode}",
                                  { cap: formatQuantity(draft.cap), uomCode: draft.uomCode },
                                )}
                              </p>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`invoice-line-${index}-unit-cost`}
                              aria-label={t(
                                "purchasing.invoiced-unit-cost-for-sku-line-line-number",
                                "Invoiced unit cost for {sku} (line {lineNumber})",
                                { sku: draft.sku, lineNumber: draft.lineNumber },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={shownUnitCost}
                              autoComplete="off"
                              placeholder="0.00"
                              disabled={stockBlocked || !canCreate}
                              aria-invalid={costInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(index, {
                                  unitCost: event.target.value,
                                  costTouched: true,
                                })
                              }
                              onBlur={(event) => {
                                const normalized = normalizeDecimalText(
                                  event.target.value,
                                );
                                if (normalized !== event.target.value) {
                                  updateDraft(index, {
                                    unitCost: normalized,
                                    costTouched: true,
                                  });
                                }
                              }}
                            />
                            {priceVariance && expected ? (
                              <p className="field-hint" data-testid={`invoice-price-variance-hint-${index}`}>
                                {t(
                                  "purchasing.price-variance-beyond-tolerance-percent-tolerance-flagged-no",
                                  "Price variance beyond {tolerancePercent}% tolerance — flagged, not blocked (expected {expected})",
                                  { tolerancePercent: formatQuantity(tolerancePercent), expected: formatMoneyGBP(expected) },
                                )}
                              </p>
                            ) : expected ? (
                              <p className="field-hint">
                                {t("purchasing.expected-expected", "Expected {expected}", { expected: formatMoneyGBP(expected) })}
                              </p>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {poDetail ? (
            <Panel aria-labelledby="invoice-entry-charges-title">
              <PanelHead
                title={t("purchasing.copied-charges", "Copied charges")}
                id="invoice-entry-charges-title"
                meta={
                  chargeCandidates.length > 0
                    ? t(
                      "purchasing.count-open-charges",
                      "{count} open charges",
                      { count: String(chargeCandidates.length).padStart(2, "0") },
                    )
                    : t("purchasing.none-open", "None open")
                }
              />
              {chargeCandidates.length === 0 ? (
                <div className="empty-state">
                  <strong>{t("purchasing.no-open-charges-to-copy", "No open charges to copy")}</strong>
                  {t(
                    "purchasing.order-charges-copy-once-on-the-first",
                    "Order charges copy once on the first invoice; receipt charges copy from posted goods receipts. Charges already billed are not listed again.",
                  )}
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table entry-lines-table">
                    <caption className="sr-only">
                      {t(
                        "purchasing.charges-copied-from-the-purchase-order-or-2",
                        "Charges copied from the purchase order or its goods receipts, with optional amount overrides.",
                      )}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("common.charge", "Charge")}</th>
                        <th scope="col">{t("common.source", "Source")}</th>
                        <th scope="col" className="num">{t("common.amount", "Amount")}</th>
                        <th scope="col" className="num">{t("purchasing.override-amount", "Override amount")}</th>
                        <th scope="col">{t("purchasing.override-reason", "Override reason")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chargeCandidates.map((candidate, index) => {
                        const edit = chargeEdits[candidate.key] ?? { amount: "", reason: "" };
                        const overrideEntered = edit.amount.trim() !== "";
                        const reasonMissing = overrideEntered && edit.reason.trim() === "";
                        const shownAmount = overrideEntered ? edit.amount : candidate.amount;
                        return (
                          <tr key={candidate.key}>
                            <td className="desc">
                              {candidate.definitionLabel}
                              <span className="cell-sub">
                                {candidate.vatRatePct
                                  ? t(
                                    "purchasing.vat-vat-rate-pct",
                                    "VAT {vatRatePct}%",
                                    { vatRatePct: formatQuantity(candidate.vatRatePct) },
                                  )
                                  : t("purchasing.no-vat", "No VAT")}
                              </span>
                            </td>
                            <td>{candidate.sourceLabel}</td>
                            <td className="num">{formatMoneyGBP(shownAmount)}</td>
                            <td className="num">
                              <Input
                                id={`invoice-charge-${index}-override-amount`}
                                aria-label={t(
                                  "purchasing.override-amount-for-charge-definition-label",
                                  "Override amount for charge {definitionLabel}",
                                  { definitionLabel: candidate.definitionLabel },
                                )}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={edit.amount}
                                autoComplete="off"
                                placeholder={candidate.amount}
                                aria-invalid={
                                  overrideEntered && !isValidUnitCost(edit.amount)
                                    ? true
                                    : undefined
                                }
                                onChange={(event) =>
                                  setChargeEdits((current) => ({
                                    ...current,
                                    [candidate.key]: {
                                      amount: event.target.value,
                                      reason: current[candidate.key]?.reason ?? "",
                                    },
                                  }))
                                }
                                onBlur={(event) => {
                                  const normalized = normalizeDecimalText(
                                    event.target.value,
                                  );
                                  if (normalized !== event.target.value) {
                                    setChargeEdits((current) => ({
                                      ...current,
                                      [candidate.key]: {
                                        amount: normalized,
                                        reason: current[candidate.key]?.reason ?? "",
                                      },
                                    }));
                                  }
                                }}
                              />
                            </td>
                            <td>
                              <Input
                                id={`invoice-charge-${index}-override-reason`}
                                aria-label={t(
                                  "purchasing.override-reason-for-charge-definition-label",
                                  "Override reason for charge {definitionLabel}",
                                  { definitionLabel: candidate.definitionLabel },
                                )}
                                value={edit.reason}
                                autoComplete="off"
                                maxLength={255}
                                placeholder={t("common.reason-2", "Reason *")}
                                aria-invalid={reasonMissing ? true : undefined}
                                onChange={(event) =>
                                  setChargeEdits((current) => ({
                                    ...current,
                                    [candidate.key]: {
                                      amount: current[candidate.key]?.amount ?? "",
                                      reason: event.target.value,
                                    },
                                  }))
                                }
                              />
                              {reasonMissing ? (
                                <p className="field-error">
                                  {t("purchasing.an-override-requires-a-reason", "An override requires a reason")}
                                </p>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("purchasing.purchase-invoice-checks", "Purchase invoice checks")}>
          <Panel aria-labelledby="invoice-entry-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="invoice-entry-checks-title" meta={t("purchasing.before-recording", "Before recording")} />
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
                  "purchasing.recording-posts-grni-vat-input-price-variance",
                  "Recording posts GRNI, VAT input, price variance and AP in one journal. Inventory is not debited again. A recorded invoice cannot be edited — use void to correct it.",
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
                {posting ? t("common.action-recording", "Recording…") : t("purchasing.record-invoice", "Record invoice")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
