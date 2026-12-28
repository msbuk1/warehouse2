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
        sourceLabel: "From purchase order · Order charge",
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
          sourceLabel: `From ${receipt.document_number} · Receipt charge`,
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
    { label: "Permission", value: canCreate ? "Create" : "Denied", ok: canCreate },
    {
      label: "Purchase order",
      value: poDetail
        ? INVOICEABLE_PO_STATUSES.includes(poDetail.status)
          ? statusLabel(poDetail.status)
          : "Not invoiceable"
        : purchaseOrderId
          ? "Loading"
          : "Not set",
      ok: Boolean(poDetail) && INVOICEABLE_PO_STATUSES.includes(poDetail?.status ?? 0),
    },
    {
      label: "Supplier reference",
      value: invoiceReference.trim() ? "Set" : "Not set",
      ok: invoiceReference.trim() !== "" && invoiceReference.trim().length <= 100,
    },
    {
      label: "Document date",
      value: documentDate ? "Set" : "Not set",
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: "Lines to invoice",
      value: enteredDrafts.length > 0 ? `${enteredDrafts.length} set` : "None set",
      ok: enteredDrafts.length > 0,
    },
    {
      label: "Quantities",
      value:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk)
          ? "Valid"
          : "Invalid",
      ok:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk),
    },
    {
      label: "Unit costs",
      value: enteredDrafts.every((draft) => lineChecks(draft).costOk) ? "Valid" : "Invalid",
      ok: enteredDrafts.every((draft) => lineChecks(draft).costOk),
    },
    {
      label: "Charge overrides",
      value: chargeOverridesOk ? "Reason set" : "Reason required",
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
          ? "Purchase invoice recorded. Price variance flagged."
          : "Purchase invoice recorded.",
      );
      void navigate({
        to: "/purchasing/purchase-invoices/$purchaseInvoiceId",
        params: { purchaseInvoiceId: created.data.id },
      });
    } catch (error) {
      const message = apiErrorMessage(error, "The purchase invoice could not be recorded.");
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
        title="New purchase invoice"
        subtitle="Records on entry · GRNI, VAT, PPV and AP post together"
        breadcrumbs={[
          { label: "Purchasing" },
          { label: "Purchase invoices", to: "/purchasing/purchase-invoices" },
          { label: "New invoice" },
        ]}
        actions={
          <Link className="btn" to="/purchasing/purchase-invoices">
            Cancel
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
          purchasing:invoice:create is required to record a purchase invoice.
        </div>
      ) : null}
      {poNotInvoiceable ? (
        <div className="error-state" role="alert">
          An invoice can only be recorded against a confirmed, partly
          received or received purchase order. This order is{" "}
          {poDetail ? statusLabel(poDetail.status) : ""}. Stock lines also need
          receipt to have started (partly received or received).
        </div>
      ) : null}

      <Panel aria-labelledby="invoice-entry-meta-title">
        <PanelHead title="Supplier invoice" id="invoice-entry-meta-title" meta="Entry" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-po">
              Purchase order *
            </label>
            <Select
              id="invoice-po"
              aria-label="Purchase order"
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
                  ? "Loading purchase orders"
                  : "Select purchase order"}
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
              Supplier invoice reference *
            </label>
            <Input
              id="invoice-reference"
              aria-label="Supplier invoice reference"
              autoComplete="off"
              maxLength={100}
              value={invoiceReference}
              placeholder="e.g. INV-8841"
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
              <p className="field-hint">Unique per supplier · Voided references can be reissued</p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="invoice-document-date">
              Document date (tax point) *
            </label>
            <Input
              id="invoice-document-date"
              aria-label="Document date"
              type="date"
              value={documentDate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">Supplier / warehouse</span>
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
              ? "Invoice price tolerance: loading company settings…"
              : settingsQuery.isError
                ? "Invoice price tolerance unavailable without settings access — the server applies the configured tolerance; a cost beyond it flags price variance without blocking."
                : `Invoice price tolerance: ${formatQuantity(tolerancePercent)}% of the expected cost (company settings). A cost beyond it flags price variance on the invoice — flagged, not blocked.`}
          </p>
          <p className="doc-summary-note" data-testid="invoice-accounting-note">
            The accounting date is set on posting from the AP cutoff. The
            document date above is preserved as the tax point; if its period
            has closed for AP, the invoice posts in the current open period
            and is flagged late on the detail.
          </p>
          {poDetail ? (
            <p className="doc-summary-note">
              Order status:{" "}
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
              title="Invoice lines"
              id="invoice-entry-lines-title"
              meta={poDetail ? `${String(drafts.length).padStart(2, "0")} lines` : "No order selected"}
            />
            {poQuery.isPending && purchaseOrderId ? (
              <div className="empty-state">
                <strong>Loading purchase order</strong>
                Reading the order lines.
              </div>
            ) : poQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(poQuery.error, "The purchase order could not be loaded.")}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void poQuery.refetch()}>Retry</Button>
                </div>
              </PanelBody>
            ) : !poDetail ? (
              <div className="empty-state">
                <strong>No purchase order selected</strong>
                Select a confirmed, partly received or received order to
                invoice against its lines.
              </div>
            ) : drafts.length === 0 ? (
              <div className="empty-state">
                <strong>No order lines</strong>
                This order has no lines to invoice.
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table invoice-lines-table">
                  <caption className="sr-only">
                    Purchase order lines with received and invoiced quantities,
                    the quantity to invoice now and the invoiced unit cost.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">Description</th>
                      <th scope="col" className="num">Ordered</th>
                      <th scope="col" className="num">Received</th>
                      <th scope="col" className="num">Closed</th>
                      <th scope="col" className="num">Invoiced</th>
                      <th scope="col" className="num">Remaining</th>
                      <th scope="col">GRN line / expense account</th>
                      <th scope="col" className="num">Invoice qty</th>
                      <th scope="col" className="num">Unit cost</th>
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
                          expenseLabel = "Resolved by determination on posting";
                        } else if (expenseQuery?.isPending) {
                          expenseLabel = "Loading…";
                        } else if (expenseQuery?.isError) {
                          expenseLabel = "Resolved on posting";
                        } else if (expenseQuery?.data?.code) {
                          expenseLabel = `${expenseQuery.data.code} · ${expenseQuery.data.name ?? ""}`;
                        } else {
                          expenseLabel = "Not set";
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
                              {draft.isStock ? "" : " · No stock line"}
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
                                  Needs receipt first — available once partly
                                  received
                                </span>
                              ) : grnOptions.length === 0 ? (
                                <span className="field-hint">
                                  No posted GRN line for this line
                                </span>
                              ) : (
                                <Select
                                  id={`invoice-line-${index}-grn-line`}
                                  aria-label={`Goods receipt line for ${draft.sku} (line ${draft.lineNumber})`}
                                  value={effectiveGrnLineId(draft)}
                                  onChange={(event) =>
                                    updateDraft(index, {
                                      goodsReceiptLineId: event.target.value,
                                      grnTouched: true,
                                    })
                                  }
                                >
                                  <option value="">Select GRN line</option>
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
                              aria-label={`Invoice quantity for ${draft.sku} (line ${draft.lineNumber})`}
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
                                Stock lines can only be invoiced once
                                receipt has started
                              </p>
                            ) : capZero && !draft.isStock ? (
                              <p className="field-hint">
                                Nothing left to invoice on this line
                              </p>
                            ) : capZero ? (
                              <p className="field-hint">
                                Received quantity is fully invoiced
                              </p>
                            ) : precisionExceeded ? (
                              <p
                                className="field-error"
                                data-testid={`invoice-quantity-precision-error-${index}`}
                              >
                                Quantity for {draft.uomCode} allows{" "}
                                {uomPrecision} decimal places
                              </p>
                            ) : qtyInvalid && overCap ? (
                              <p className="field-error">
                                Above remaining {formatQuantity(draft.cap)}{" "}
                                {draft.uomCode} — quantity above{" "}
                                {draft.isStock ? "received" : "ordered"} is
                                rejected
                              </p>
                            ) : qtyInvalid ? (
                              <p className="field-error">Qty must be &gt; 0</p>
                            ) : (
                              <p className="field-hint">
                                Remaining {formatQuantity(draft.cap)} {draft.uomCode}
                              </p>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`invoice-line-${index}-unit-cost`}
                              aria-label={`Invoiced unit cost for ${draft.sku} (line ${draft.lineNumber})`}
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
                                Price variance beyond{" "}
                                {formatQuantity(tolerancePercent)}% tolerance —
                                flagged, not blocked (expected{" "}
                                {formatMoneyGBP(expected)})
                              </p>
                            ) : expected ? (
                              <p className="field-hint">
                                Expected {formatMoneyGBP(expected)}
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
                title="Copied charges"
                id="invoice-entry-charges-title"
                meta={
                  chargeCandidates.length > 0
                    ? `${String(chargeCandidates.length).padStart(2, "0")} open charges`
                    : "None open"
                }
              />
              {chargeCandidates.length === 0 ? (
                <div className="empty-state">
                  <strong>No open charges to copy</strong>
                  Order charges copy once on the first invoice; receipt
                  charges copy from posted goods receipts. Charges already
                  billed are not listed again.
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table entry-lines-table">
                    <caption className="sr-only">
                      Charges copied from the purchase order or its goods
                      receipts, with optional amount overrides.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Charge</th>
                        <th scope="col">Source</th>
                        <th scope="col" className="num">Amount</th>
                        <th scope="col" className="num">Override amount</th>
                        <th scope="col">Override reason</th>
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
                                  ? `VAT ${formatQuantity(candidate.vatRatePct)}%`
                                  : "No VAT"}
                              </span>
                            </td>
                            <td>{candidate.sourceLabel}</td>
                            <td className="num">{formatMoneyGBP(shownAmount)}</td>
                            <td className="num">
                              <Input
                                id={`invoice-charge-${index}-override-amount`}
                                aria-label={`Override amount for charge ${candidate.definitionLabel}`}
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
                                aria-label={`Override reason for charge ${candidate.definitionLabel}`}
                                value={edit.reason}
                                autoComplete="off"
                                maxLength={255}
                                placeholder="Reason *"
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
                                  An override requires a reason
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

        <aside className="rail" aria-label="Purchase invoice checks">
          <Panel aria-labelledby="invoice-entry-checks-title">
            <PanelHead title="Checks" id="invoice-entry-checks-title" meta="Before recording" />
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
                Recording posts GRNI, VAT input, price variance and AP in one
                journal. Inventory is not debited again. A recorded invoice
                cannot be edited — use void to correct it.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPost}
                onClick={() => void handlePost()}
              >
                {posting ? "Recording…" : "Record invoice"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
