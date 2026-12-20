import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { WorkflowStrip, type WorkflowStep } from "@/components/ui/workflow-strip";
import { AttachmentsPanel } from "@/features/attachments/attachments-panel";
import { SharedChargesPanel } from "@/features/charges/charges-panel";
import { trimDecimalZeros } from "@/features/charges/constants";
import type { DocumentChargeSnapshot } from "@/features/charges/api";
import {
  formatQuantity,
  formatTimestamp,
  subtractDecimalStrings,
} from "@/features/inventory/format";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import { apiErrorMessage } from "@/features/ledger/errors";
import {
  resolveDimension as resolveDimensionValue,
  type DimensionOwnerType,
} from "@/features/ledger/api";
import {
  dimensionDefaultsQueryOptions,
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
  vatCodesQueryOptions,
} from "@/features/ledger/queries";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import {
  downloadPdfBlob,
  generatePurchaseOrderPdf,
} from "@/features/documents/api";
import { activeTemplatesQueryOptions } from "@/features/documents/queries";
import type { ProductRecord } from "@/lib/api/catalog";
import type { ApiResult } from "@/lib/api/client";
import {
  itemSuppliersQueryOptions,
  productsQueryOptions,
  uomsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  paymentTermsQueryOptions,
  suppliersQueryOptions,
} from "@/features/partners/queries";
import type { PurchaseOrderChargeRequest, PurchaseOrderLineOut, PurchaseOrderOut } from "./api";
import {
  EDITABLE_STATUSES,
  NON_STOCK_PRODUCT_TYPE_CODES,
  PRINT_STATUSES,
  WORKFLOW_STEPS,
  statusLabel,
  statusTone,
} from "./constants";
import { apiErrorMessage as poErrorMessage, isUnauthenticated } from "./errors";
import { supplierLabel, supplierPickerColumns } from "./picker-columns";
import {
  assessPurchaseOrder,
  formatReceivedPercent,
  isPositiveQuantity,
  isValidDiscountPercent,
  isValidUnitCost,
  lineNetAmount,
  vatAmount,
} from "./schemas";
import { grnStatusLabel } from "./receiving-constants";
import { goodsReceiptsQueryOptions } from "./receiving-queries";
import {
  cancelPurchaseOrderAndInvalidate,
  closeShortPurchaseOrderAndInvalidate,
  closeShortPurchaseOrderLineAndInvalidate,
  confirmPurchaseOrderAndInvalidate,
  copyPurchaseOrderAndInvalidate,
  createPurchaseOrderAndInvalidate,
  enterPurchaseOrderAndInvalidate,
  planPurchaseOrderAndInvalidate,
  purchaseOrderQueryOptions,
  updatePurchaseOrderAndInvalidate,
} from "./queries";

export interface PurchaseOrderFormPageProps {
  purchaseOrderId?: string;
  /** `purchasing:order:create` — shows [ COPY ] on an existing order. */
  canCreate?: boolean;
  canEdit: boolean;
  canConfirm: boolean;
  canCancel: boolean;
  canOverrideCharges: boolean;
  /** Feature 10: `purchasing:receipt:create` — shows RECEIVE GOODS at 30/40. */
  canReceive: boolean;
  /** Feature 10: `purchasing:order:close` — shows close-short actions. */
  canClose: boolean;
  /** Feature 10: `purchasing:receipt:view` — loads related GRNs in the rail. */
  canViewReceipts: boolean;
  /** Feature 11: `purchasing:invoice:create` — shows RECORD INVOICE at 30/40/50. */
  canCreateInvoice?: boolean;
  buyerLabel?: string;
}

interface DraftLine {
  key: string;
  id: string | null;
  productId: string;
  productSku: string;
  productDescription: string;
  productTypeCode: string;
  uomCode: string;
  quantity: string;
  unitCost: string;
  discountPercent: string;
  expectedDate: string;
  vatCodeId: string | null;
  vatRatePct: string | null;
  quantityReceived: string;
  quantityClosed: string;
  quantityInvoiced: string;
  dimensions: Record<string, string>;
}

let draftLineCounter = 0;

function blankLine(expectedDate: string): DraftLine {
  draftLineCounter += 1;
  return {
    key: `po-line-${draftLineCounter}`,
    id: null,
    productId: "",
    productSku: "",
    productDescription: "",
    productTypeCode: "",
    uomCode: "",
    quantity: "",
    unitCost: "",
    discountPercent: "0",
    expectedDate,
    vatCodeId: null,
    vatRatePct: null,
    quantityReceived: "0",
    quantityClosed: "0",
    quantityInvoiced: "0",
    dimensions: {},
  };
}

function isBlankLine(line: DraftLine): boolean {
  return (
    !line.id &&
    !line.productId &&
    line.quantity.trim() === "" &&
    line.unitCost.trim() === "" &&
    (line.discountPercent.trim() === "" || line.discountPercent.trim() === "0") &&
    line.expectedDate.trim() === ""
  );
}

function withTrailingBlank(lines: DraftLine[], expectedDate: string): DraftLine[] {
  if (lines.length === 0) {
    return [blankLine(expectedDate)];
  }
  const last = lines[lines.length - 1];
  if (last && last.productId) {
    return [...lines, blankLine(expectedDate)];
  }
  return lines;
}

function dimensionsFromLine(
  dimensions: PurchaseOrderLineOut["dimensions"],
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!dimensions) {
    return result;
  }
  if (Array.isArray(dimensions)) {
    for (const entry of dimensions) {
      const dimensionId = entry.dimension_id;
      const valueId = entry.value_id;
      if (typeof dimensionId === "string" && typeof valueId === "string") {
        result[dimensionId] = valueId;
      }
    }
    return result;
  }
  for (const [key, value] of Object.entries(dimensions)) {
    if (typeof value === "string") {
      result[key] = value;
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.value_id === "string") {
        result[key] = record.value_id;
      }
    }
  }
  return result;
}

function draftLineFromServer(line: PurchaseOrderLineOut): DraftLine {
  draftLineCounter += 1;
  return {
    key: `po-line-${draftLineCounter}`,
    id: line.id,
    productId: line.product_id,
    productSku: line.product_sku,
    productDescription: line.product_description,
    productTypeCode: line.product_type_code,
    uomCode: line.uom_code,
    quantity: line.quantity,
    unitCost: line.unit_cost,
    discountPercent: line.discount_percent,
    expectedDate: line.expected_date ?? "",
    vatCodeId: line.vat_code_id,
    vatRatePct: line.vat_rate_pct,
    quantityReceived: line.quantity_received,
    quantityClosed: line.quantity_closed,
    quantityInvoiced: line.quantity_invoiced ?? "0",
    dimensions: dimensionsFromLine(line.dimensions),
  };
}

function chargesFromDetail(detail: PurchaseOrderOut): DocumentChargeSnapshot[] {
  return detail.charges.map((charge) => ({
    charge_definition_id: charge.charge_definition_id ?? "",
    definition_code: charge.definition_code,
    definition_name: charge.definition_name,
    side: charge.side,
    basis: charge.basis,
    applies_per: charge.applies_per,
    rate: charge.rate,
    basis_quantity: charge.basis_quantity,
    amount: charge.amount,
    vat_code_id: charge.vat_code_id,
    vat_rate_pct: charge.vat_rate_pct,
    account_role: charge.account_role,
    account_id: charge.resolved_account_id,
    account_code: null,
    account_name: null,
    override_amount: charge.override_amount,
    override_reason: charge.override_reason,
    is_overridden: charge.is_overridden,
  }));
}

interface DetailDraft {
  supplierId: string;
  warehouseId: string;
  orderDate: string;
  paymentTermId: string;
  reference: string;
  headerExpectedDate: string;
  lines: DraftLine[];
  charges: DocumentChargeSnapshot[];
}

function draftFromDetail(detail: PurchaseOrderOut): DetailDraft {
  return {
    supplierId: detail.supplier_id ?? "",
    warehouseId: detail.warehouse_id ?? "",
    orderDate: detail.order_date,
    paymentTermId: detail.payment_term_id ?? "",
    reference: detail.reference ?? "",
    headerExpectedDate: detail.earliest_expected_date ?? "",
    lines: detail.lines.map(draftLineFromServer),
    charges: chargesFromDetail(detail),
  };
}

function isStructurallyValidLine(line: DraftLine): boolean {
  return (
    isPositiveQuantity(line.quantity) &&
    isValidUnitCost(line.unitCost) &&
    (line.discountPercent.trim() === "" ||
      isValidDiscountPercent(line.discountPercent))
  );
}

/**
 * One form screen for new, Planned (10), Entered (20) and Confirmed (30)
 * orders — all editable within the backend rules; status 40+ and 90/99
 * render read-only. The Planned/Entered toggle drives the command
 * sequencing on save (PATCH → enter, or plan → PATCH) described in the
 * feature 09 user decisions. Money and quantities stay decimal strings
 * end to end; totals after a save always come from the server response.
 */
export function PurchaseOrderFormPage({
  purchaseOrderId,
  canCreate = false,
  canEdit,
  canConfirm,
  canCancel,
  canOverrideCharges,
  canReceive,
  canClose,
  canViewReceipts,
  canCreateInvoice = false,
  buyerLabel,
}: PurchaseOrderFormPageProps) {
  const isNew = purchaseOrderId === undefined;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const detailQuery = useQuery({
    ...purchaseOrderQueryOptions(purchaseOrderId ?? ""),
    enabled: !isNew,
  });

  const [detail, setDetail] = useState<PurchaseOrderOut | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [orderDate, setOrderDate] = useState(() => todayISODate());
  const [headerExpectedDate, setHeaderExpectedDate] = useState(() =>
    addDaysToISODate(todayISODate(), 7),
  );
  const [paymentTermId, setPaymentTermId] = useState("");
  const [reference, setReference] = useState("");
  const [intendedStatus, setIntendedStatus] = useState<10 | 20>(20);
  const [lines, setLines] = useState<DraftLine[]>(() => [
    blankLine(addDaysToISODate(todayISODate(), 7)),
  ]);
  const [charges, setCharges] = useState<DocumentChargeSnapshot[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);
  const [productPickerIndex, setProductPickerIndex] = useState<number | null>(null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [closeTarget, setCloseTarget] = useState<
    { type: "order" } | { type: "line"; index: number } | null
  >(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [documentTemplateId, setDocumentTemplateId] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const initializedRef = useRef<string | null>(null);
  const termsTouchedRef = useRef(false);
  const documentTemplateTouchedRef = useRef(false);

  const applyResult = useCallback(
    (
      result: ApiResult<PurchaseOrderOut>,
      opts: { resetDraft?: boolean; keepIntended?: boolean } = {},
    ) => {
      const data = result.data;
      const resetDraft = opts.resetDraft ?? true;
      setDetail(data);
      setEtag(result.etag ?? `"${data.version}"`);
      if (!resetDraft) {
        return;
      }
      const draft = draftFromDetail(data);
      setSupplierId(draft.supplierId);
      setWarehouseId(draft.warehouseId);
      setOrderDate(draft.orderDate);
      setPaymentTermId(draft.paymentTermId);
      setReference(draft.reference);
      setHeaderExpectedDate(draft.headerExpectedDate);
      setLines(
        EDITABLE_STATUSES.includes(data.status)
          ? withTrailingBlank(draft.lines, draft.headerExpectedDate)
          : draft.lines,
      );
      setCharges(draft.charges);
      if (!opts.keepIntended && (data.status === 10 || data.status === 20)) {
        setIntendedStatus(data.status);
      }
      setIsDirty(false);
    },
    [],
  );

  useEffect(() => {
    if (isNew || !detailQuery.data || initializedRef.current === purchaseOrderId) {
      return;
    }
    initializedRef.current = purchaseOrderId ?? null;
    applyResult(detailQuery.data);
  }, [applyResult, detailQuery.data, isNew, purchaseOrderId]);

  // Reference data ------------------------------------------------------------
  const suppliersQuery = useQuery(suppliersQueryOptions({ isActive: true, pageSize: 100 }));
  const suppliers = useMemo(() => suppliersQuery.data?.data ?? [], [suppliersQuery.data?.data]);
  const supplierById = useMemo(
    () => new Map(suppliers.map((row) => [row.id, row])),
    [suppliers],
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ isActive: true, pageSize: 100 }));
  const warehouses = useMemo(
    () => warehousesQuery.data?.data ?? [],
    [warehousesQuery.data?.data],
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => (productsQuery.data?.data ?? []).filter((row) => row.is_active),
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );
  const uomsQuery = useQuery(uomsQueryOptions({ pageSize: 100 }));
  const uomById = useMemo(
    () => new Map((uomsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [uomsQuery.data?.data],
  );
  const paymentTermsQuery = useQuery(
    paymentTermsQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const paymentTerms = useMemo(
    () => paymentTermsQuery.data?.data ?? [],
    [paymentTermsQuery.data?.data],
  );
  const termById = useMemo(
    () => new Map(paymentTerms.map((row) => [row.id, row])),
    [paymentTerms],
  );
  const termLabel = useCallback(
    (id: string | null) => {
      if (!id) return "—";
      const term = termById.get(id);
      return term ? `${term.code} · ${term.name}` : "—";
    },
    [termById],
  );
  const vatCodesQuery = useQuery(vatCodesQueryOptions());
  const vatCodeById = useMemo(
    () => new Map((vatCodesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [vatCodesQuery.data?.data],
  );

  const dimensionsQuery = useQuery(dimensionsQueryOptions());
  const activeDimensions = useMemo(
    () => (dimensionsQuery.data?.data ?? []).filter((row) => row.is_active),
    [dimensionsQuery.data?.data],
  );
  const dimensionValuesQueries = useQueries({
    queries: activeDimensions.map((dimension) =>
      dimensionValuesQueryOptions(dimension.id),
    ),
  });
  const dimensionValuesById = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string; is_active: boolean }[]>();
    activeDimensions.forEach((dimension, index) => {
      map.set(dimension.id, dimensionValuesQueries[index]?.data?.data ?? []);
    });
    return map;
  }, [activeDimensions, dimensionValuesQueries]);

  // Derived state -------------------------------------------------------------
  const status = detail?.status ?? null;
  const readOnly = !isNew && status !== null && !EDITABLE_STATUSES.includes(status);
  const editable = !readOnly && canEdit;
  const toggleVisible = editable && (isNew || status === 10 || status === 20);
  const showConfirmAsAction = !isNew && status === 20 && canConfirm && !readOnly;
  const showCancelAction =
    !isNew && status !== null && EDITABLE_STATUSES.includes(status) && canCancel;
  const canPrint = status !== null && PRINT_STATUSES.includes(status);
  // Feature 10: receiving is open only at Confirmed/Partially Received.
  const showReceiveAction =
    detail !== null && (status === 30 || status === 40) && canReceive;
  // Feature 11: invoicing opens at Confirmed (non-stock lines) and from
  // Partially Received onward for stock.
  const showInvoiceAction =
    detail !== null &&
    (status === 30 || status === 40 || status === 50) &&
    canCreateInvoice;
  const showInvoicingProgress =
    detail !== null &&
    (status === 30 || status === 40 || status === 50 || status === 90);
  const invoicingTotals = useMemo(() => {
    let invoiced = "0";
    let remaining = "0";
    for (const line of lines) {
      if (!line.productId) continue;
      const lineInvoiced = line.quantityInvoiced || "0";
      invoiced = addDecimalStrings(invoiced, lineInvoiced);
      const base = NON_STOCK_PRODUCT_TYPE_CODES.has(
        line.productTypeCode.toUpperCase(),
      )
        ? subtractDecimalStrings(line.quantity, line.quantityClosed)
        : line.quantityReceived;
      const left = subtractDecimalStrings(base, lineInvoiced);
      if (compareDecimalStrings(left, "0") > 0) {
        remaining = addDecimalStrings(remaining, left);
      }
    }
    return { invoiced, remaining };
  }, [lines]);
  const showCloseOrderAction =
    detail !== null && (status === 30 || status === 40) && canClose && !isDirty;
  // Line-level close-short is offered on the read-only (40) progress view;
  // at 30 the order-level CLOSE SHORT covers closing before receipt starts.
  const showLineCloseAction =
    detail !== null && status === 40 && canClose && !isDirty;
  const showReceivingProgress =
    detail !== null && (status === 40 || status === 50 || status === 90);

  const relatedReceiptsQuery = useQuery({
    ...goodsReceiptsQueryOptions({
      purchaseOrderId: detail?.id ?? "",
      pageSize: 20,
    }),
    enabled:
      canViewReceipts &&
      detail !== null &&
      (status === 30 || status === 40 || status === 50 || status === 90),
  });
  const relatedReceipts = useMemo(
    () => relatedReceiptsQuery.data?.data ?? [],
    [relatedReceiptsQuery.data?.data],
  );

  const documentTemplatesQuery = useQuery({
    ...activeTemplatesQueryOptions({
      documentType: "purchase_order",
      supplierId: detail?.supplier_id ?? undefined,
    }),
    enabled: canPrint && detail !== null,
  });
  const documentTemplates = useMemo(
    () => documentTemplatesQuery.data ?? [],
    [documentTemplatesQuery.data],
  );

  useEffect(() => {
    if (documentTemplateTouchedRef.current || documentTemplates.length === 0) {
      return;
    }
    const supplierDefault = documentTemplates.find(
      (row) =>
        row.is_default &&
        row.supplier_id !== null &&
        row.supplier_id === detail?.supplier_id,
    );
    const globalDefault = documentTemplates.find(
      (row) =>
        row.is_default && row.supplier_id === null && row.customer_id === null,
    );
    setDocumentTemplateId(
      (supplierDefault ?? globalDefault ?? documentTemplates[0])?.id ?? "",
    );
  }, [detail?.supplier_id, documentTemplates]);

  const assessment = useMemo(
    () =>
      assessPurchaseOrder({
        supplierId,
        warehouseId,
        lines: lines.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          discountPercent: line.discountPercent,
          expectedDate: line.expectedDate,
        })),
      }),
    [supplierId, warehouseId, lines],
  );

  const pickedLines = useMemo(
    () => lines.filter((line) => line.productId),
    [lines],
  );

  const resolveVatForLine = useCallback(
    (line: DraftLine): { code: string; rate: string } | null => {
      const product = line.productId ? productById.get(line.productId) : undefined;
      const supplier = supplierId ? supplierById.get(supplierId) : undefined;
      const vatCodeId =
        line.vatCodeId ?? product?.vat_code_id ?? supplier?.vat_code_id ?? null;
      if (!vatCodeId) {
        return null;
      }
      const vatCode = vatCodeById.get(vatCodeId);
      if (!vatCode) {
        return null;
      }
      const onDate = orderDate || todayISODate();
      const effective = vatCode.rates.filter((rate) => {
        const fromOk = !rate.valid_from || rate.valid_from <= onDate;
        const toOk = !rate.valid_to || rate.valid_to >= onDate;
        return fromOk && toOk;
      });
      effective.sort((a, b) =>
        (a.valid_from ?? "").localeCompare(b.valid_from ?? ""),
      );
      const rate = effective[effective.length - 1];
      if (!rate) {
        return null;
      }
      return { code: vatCode.code, rate: rate.rate_pct };
    },
    [orderDate, productById, supplierById, supplierId, vatCodeById],
  );

  const liveTotals = useMemo(() => {
    const subtotal = sumDecimalStrings(
      pickedLines.map((line) =>
        lineNetAmount(line.quantity, line.unitCost, line.discountPercent),
      ),
    );
    let vatKnown = true;
    let vat = "0";
    for (const line of pickedLines) {
      const resolved = resolveVatForLine(line);
      if (!resolved) {
        vatKnown = false;
        break;
      }
      vat = addDecimalStrings(
        vat,
        vatAmount(
          lineNetAmount(line.quantity, line.unitCost, line.discountPercent),
          resolved.rate,
        ),
      );
    }
    const chargesNet = sumDecimalStrings(
      charges.map((charge) => charge.override_amount ?? charge.amount),
    );
    let chargesVat = "0";
    for (const charge of charges) {
      if (charge.vat_rate_pct) {
        chargesVat = addDecimalStrings(
          chargesVat,
          vatAmount(charge.override_amount ?? charge.amount, charge.vat_rate_pct),
        );
      }
    }
    return { subtotal, vatKnown, vat, chargesNet, chargesVat };
  }, [charges, pickedLines, resolveVatForLine]);

  const useServerTotals = detail !== null && !isDirty;
  const shownSubtotal = useServerTotals ? detail.line_net_total : liveTotals.subtotal;
  const shownVat: string | null = useServerTotals
    ? detail.line_vat_total
    : liveTotals.vatKnown
      ? liveTotals.vat
      : pickedLines.length === 0
        ? "0"
        : null;
  const shownChargesNet = useServerTotals
    ? detail.charge_net_total
    : liveTotals.chargesNet;
  const shownChargesVat = useServerTotals
    ? detail.charge_vat_total
    : liveTotals.chargesVat;
  const shownGrand: string | null =
    useServerTotals || shownVat === null
      ? useServerTotals
        ? detail.grand_total
        : null
      : addDecimalStrings(
          addDecimalStrings(shownSubtotal, shownVat),
          addDecimalStrings(shownChargesNet, shownChargesVat),
        );

  const workflowSteps: WorkflowStep[] = WORKFLOW_STEPS.map((step) => {
    let state: WorkflowStep["state"] = "pending";
    const current = detail?.status ?? intendedStatus;
    if (detail?.status !== 99) {
      if (step.status === current) {
        state = "current";
      } else if (step.status < current) {
        state = "done";
      }
    }
    let meta: string | undefined;
    if (detail) {
      if (step.status === 10) {
        meta = formatTimestamp(detail.created_at);
      } else if (step.status === 30) {
        meta = detail.confirmed_at
          ? `${formatTimestamp(detail.confirmed_at)} · ${detail.confirmed_by ?? ""}`
          : detail.status < 30
            ? "NOT SENT"
            : undefined;
      } else if (step.status === 90 && detail.closed_at) {
        meta = `${formatTimestamp(detail.closed_at)} · ${detail.closed_by ?? ""}`;
      }
    }
    return { label: step.label, state, meta };
  });

  const hintVisible =
    saveAttempted &&
    formError !== null &&
    ((toggleVisible && intendedStatus >= 20) || status === 30);

  const currentEtag = (): string => {
    if (etag) return etag;
    if (detail) return `"${detail.version}"`;
    throw new Error("THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.");
  };

  // Payload builders ----------------------------------------------------------
  const buildLinePayloads = (mode: "strict" | "planned") => {
    const source =
      mode === "planned" ? pickedLines.filter(isStructurallyValidLine) : pickedLines;
    return source.map((line) => {
      const dimensions = Object.fromEntries(
        Object.entries(line.dimensions).filter(([, value]) => value),
      );
      return {
        ...(line.id ? { id: line.id } : {}),
        product_id: line.productId,
        quantity: line.quantity.trim() || "0",
        unit_cost: line.unitCost.trim(),
        discount_percent: line.discountPercent.trim() || "0",
        expected_date: line.expectedDate.trim() || null,
        ...(Object.keys(dimensions).length > 0 ? { dimensions } : {}),
      };
    });
  };

  const buildChargePayloads = (): PurchaseOrderChargeRequest[] =>
    charges
      .filter((charge) => charge.charge_definition_id)
      .map((charge) => ({
        charge_definition_id: charge.charge_definition_id,
        ...(charge.override_amount !== null
          ? { override_amount: charge.override_amount }
          : {}),
        ...(charge.override_reason !== null
          ? { override_reason: charge.override_reason }
          : {}),
        ...(charge.is_overridden ? { is_overridden: true } : {}),
      }));

  const headerPayload = (mode: "strict" | "planned") => ({
    supplier_id: supplierId || null,
    warehouse_id: warehouseId || null,
    order_date: orderDate || null,
    payment_term_id: paymentTermId || null,
    reference: reference.trim() || null,
    lines: buildLinePayloads(mode),
    charges: buildChargePayloads(),
  });

  /** Core save orchestration; throws on failure so confirm can chain. */
  const savePurchaseOrder = async (): Promise<PurchaseOrderOut> => {
    if (isNew) {
      const mode = intendedStatus === 10 ? "planned" : "strict";
      const result = await createPurchaseOrderAndInvalidate(queryClient, {
        initial_status: intendedStatus,
        ...headerPayload(mode),
      });
      applyResult(result);
      return result.data;
    }
    if (!detail) {
      throw new Error("THE PURCHASE ORDER IS NOT LOADED.");
    }
    const id = detail.id;
    if (detail.status === 10 && intendedStatus === 20 && toggleVisible) {
      const patched = await updatePurchaseOrderAndInvalidate(
        queryClient,
        id,
        headerPayload("planned"),
        currentEtag(),
      );
      applyResult(patched, { keepIntended: true });
      try {
        const entered = await enterPurchaseOrderAndInvalidate(queryClient, id);
        applyResult(entered);
        return entered.data;
      } catch (error) {
        // The PATCH saved as Planned (10); the intended Entered (20)
        // toggle is still unsaved, so keep the unsaved marker showing.
        setIsDirty(true);
        throw error;
      }
    }
    if (detail.status === 20 && intendedStatus === 10 && toggleVisible) {
      const planned = await planPurchaseOrderAndInvalidate(queryClient, id);
      applyResult(planned, { resetDraft: false });
      const patchedEtag = planned.etag ?? `"${planned.data.version}"`;
      const patched = await updatePurchaseOrderAndInvalidate(
        queryClient,
        id,
        headerPayload("planned"),
        patchedEtag,
      );
      applyResult(patched);
      return patched.data;
    }
    const mode = toggleVisible && intendedStatus === 10 ? "planned" : "strict";
    const patched = await updatePurchaseOrderAndInvalidate(
      queryClient,
      id,
      headerPayload(mode),
      currentEtag(),
    );
    applyResult(patched);
    return patched.data;
  };

  const handleSave = async () => {
    if (busyAction) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("SAVE");
    try {
      const saved = await savePurchaseOrder();
      showToast(
        saved.status === 10
          ? "PURCHASE ORDER PLANNED."
          : saved.status === 30
            ? "PURCHASE ORDER SAVED."
            : "PURCHASE ORDER ENTERED.",
      );
      if (isNew) {
        void navigate({
          to: "/purchasing/purchase-orders/$purchaseOrderId",
          params: { purchaseOrderId: saved.id },
          replace: true,
        });
      }
    } catch (error) {
      setFormError(
        error instanceof Error && !("status" in error)
          ? error.message
          : poErrorMessage(error, "THE PURCHASE ORDER COULD NOT BE SAVED."),
      );
      setSaveAttempted(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async () => {
    if (!detail || busyAction || !canCreate) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("COPY");
    try {
      const copied = await copyPurchaseOrderAndInvalidate(
        queryClient,
        detail.id,
      );
      showToast(
        `ORDER COPIED. NEW DRAFT ${copied.data.document_number} OPENED.`,
      );
      void navigate({
        to: "/purchasing/purchase-orders/$purchaseOrderId",
        params: { purchaseOrderId: copied.data.id },
      });
    } catch (error) {
      setFormError(
        error instanceof Error && !("status" in error)
          ? error.message
          : poErrorMessage(error, "THE PURCHASE ORDER COULD NOT BE COPIED."),
      );
      setSaveAttempted(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirm = async () => {
    if (!detail || busyAction) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("CONFIRM");
    try {
      if (isDirty) {
        await savePurchaseOrder();
      }
      const confirmed = await confirmPurchaseOrderAndInvalidate(
        queryClient,
        detail.id,
      );
      applyResult(confirmed);
      showToast("PURCHASE ORDER CONFIRMED.");
    } catch (error) {
      setFormError(
        error instanceof Error && !("status" in error)
          ? error.message
          : poErrorMessage(error, "THE PURCHASE ORDER COULD NOT BE CONFIRMED."),
      );
      setSaveAttempted(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelConfirm = async (reason: string) => {
    if (!detail) return;
    setCancelBusy(true);
    setCancelError(null);
    try {
      const cancelled = await cancelPurchaseOrderAndInvalidate(
        queryClient,
        detail.id,
        reason,
      );
      applyResult(cancelled);
      setCancelOpen(false);
      showToast("PURCHASE ORDER CANCELLED.");
    } catch (error) {
      setCancelError(
        apiErrorMessage(error, "THE PURCHASE ORDER COULD NOT BE CANCELLED."),
      );
    } finally {
      setCancelBusy(false);
    }
  };

  const handleCloseConfirm = async (reason: string) => {
    if (!detail || closeTarget === null) return;
    setCloseBusy(true);
    setCloseError(null);
    try {
      const closed =
        closeTarget.type === "order"
          ? await closeShortPurchaseOrderAndInvalidate(
              queryClient,
              detail.id,
              reason,
            )
          : await closeShortPurchaseOrderLineAndInvalidate(
              queryClient,
              detail.id,
              lines[closeTarget.index]?.id ?? "",
              reason,
            );
      applyResult(closed);
      setCloseTarget(null);
      showToast("PURCHASE ORDER CLOSED SHORT.");
    } catch (error) {
      setCloseError(
        apiErrorMessage(error, "THE PURCHASE ORDER COULD NOT BE CLOSED SHORT."),
      );
    } finally {
      setCloseBusy(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!detail || pdfBusy) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      const blob = await generatePurchaseOrderPdf(
        detail.id,
        documentTemplateId || undefined,
      );
      downloadPdfBlob(blob, `${detail.document_number}.pdf`);
      showToast("PURCHASE ORDER PDF GENERATED.");
    } catch (error) {
      setPdfError(
        poErrorMessage(error, "THE PURCHASE ORDER PDF COULD NOT BE GENERATED."),
      );
    } finally {
      setPdfBusy(false);
    }
  };

  // Line editing --------------------------------------------------------------
  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
  };

  const prefillCost = useCallback(
    async (lineKey: string, productId: string, forSupplierId: string) => {
      if (!forSupplierId || !productId) return;
      try {
        const page = await queryClient.fetchQuery(
          itemSuppliersQueryOptions(productId),
        );
        const row = page.data.find(
          (entry) => entry.supplier_id === forSupplierId && entry.unit_cost,
        );
        if (!row?.unit_cost) return;
        setLines((current) =>
          current.map((line) =>
            line.key === lineKey && line.unitCost.trim() === ""
              ? { ...line, unitCost: row.unit_cost ?? "" }
              : line,
          ),
        );
      } catch {
        // No item-supplier rows (or no permission): leave the cost blank.
      }
    },
    [queryClient],
  );

  const prefillDimensions = useCallback(
    async (lineKey: string, product: ProductRecord) => {
      if (activeDimensions.length === 0) return;
      try {
        const ownerRequests: Array<[DimensionOwnerType, string]> = [
          ["product", product.id],
          ["product_category", product.category_id],
        ];
        if (supplierId) ownerRequests.push(["supplier", supplierId]);
        if (warehouseId) ownerRequests.push(["warehouse", warehouseId]);
        const merged = new Map<string, string>();
        for (const [ownerType, ownerId] of ownerRequests) {
          const out = await queryClient.fetchQuery(
            dimensionDefaultsQueryOptions(ownerType, ownerId),
          );
          for (const entry of out.defaults) {
            if (entry.value_id && !merged.has(entry.dimension_id)) {
              merged.set(entry.dimension_id, entry.value_id);
            }
          }
        }
        const resolved: Record<string, string> = {};
        for (const dimension of activeDimensions) {
          const masterValueId = merged.get(dimension.id);
          if (!masterValueId) continue;
          const outcome = await resolveDimensionValue({
            dimension_id: dimension.id,
            master_value_id: masterValueId,
          });
          if (outcome.value_id) {
            resolved[dimension.id] = outcome.value_id;
          }
        }
        if (Object.keys(resolved).length === 0) return;
        setLines((current) =>
          current.map((line) =>
            line.key === lineKey
              ? { ...line, dimensions: { ...resolved, ...line.dimensions } }
              : line,
          ),
        );
      } catch {
        // Defaults are best-effort here; the server resolves on save.
      }
    },
    [activeDimensions, queryClient, supplierId, warehouseId],
  );

  const handleProductSelect = (product: ProductRecord) => {
    const index = productPickerIndex;
    if (index === null) return;
    const target = lines[index];
    if (!target) return;
    const patch: Partial<DraftLine> = {
      productId: product.id,
      productSku: product.sku,
      productDescription: product.description,
      productTypeCode: product.type_code,
      uomCode: uomById.get(product.uom_id)?.code ?? target.uomCode,
      expectedDate: target.expectedDate || headerExpectedDate,
      vatCodeId: product.vat_code_id ?? target.vatCodeId,
      vatRatePct: target.id ? target.vatRatePct : null,
    };
    setLines((current) => {
      const next = current.map((line, i) =>
        i === index ? { ...line, ...patch } : line,
      );
      return withTrailingBlank(next, headerExpectedDate);
    });
    setIsDirty(true);
    if (supplierId) {
      void prefillCost(target.key, product.id, supplierId);
    }
    if (!target.id) {
      void prefillDimensions(target.key, product);
    }
  };

  const handleSupplierSelect = (supplierIdToUse: string) => {
    const supplier = supplierById.get(supplierIdToUse);
    setSupplierId(supplierIdToUse);
    setIsDirty(true);
    if (supplier && !termsTouchedRef.current) {
      setPaymentTermId(supplier.payment_term_id ?? "");
    }
    for (const line of lines) {
      if (line.productId && !line.id) {
        void prefillCost(line.key, line.productId, supplierIdToUse);
      }
    }
  };

  const handleWarehouseChange = (nextWarehouseId: string) => {
    setWarehouseId(nextWarehouseId);
    setIsDirty(true);
    for (const line of lines) {
      if (line.productId && !line.id) {
        const product = productById.get(line.productId);
        if (product) {
          void prefillDimensions(line.key, product);
        }
      }
    }
  };

  const addLine = () => {
    const lastIndex = lines.length - 1;
    const last = lines[lastIndex];
    if (last && !last.productId && isBlankLine(last)) {
      setProductPickerIndex(lastIndex);
      return;
    }
    setLines((current) => [...current, blankLine(headerExpectedDate)]);
    setProductPickerIndex(lastIndex + 1);
  };

  const actuallyRemoveLine = (index: number) => {
    setLines((current) => {
      const next = current.filter((_, i) => i !== index);
      return next.length === 0 ? [blankLine(headerExpectedDate)] : next;
    });
    setIsDirty(true);
    setRemoveIndex(null);
  };

  const requestRemoveLine = (index: number) => {
    const line = lines[index];
    if (
      line &&
      (line.productId || line.quantity.trim() || line.unitCost.trim())
    ) {
      setRemoveIndex(index);
    } else {
      actuallyRemoveLine(index);
    }
  };

  // Loading / error states ------------------------------------------------------
  if (!isNew && detailQuery.isPending && !detail) {
    return (
      <>
        <PageHeader
          title="PURCHASE ORDER"
          subtitle="LOADING PURCHASE ORDER"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE ORDERS", to: "/purchasing/purchase-orders" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PURCHASE ORDER</strong>
          READING THE ORDER.
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title="PURCHASE ORDER"
          subtitle="THE PURCHASE ORDER COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "PURCHASE ORDERS", to: "/purchasing/purchase-orders" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="po-load-error-title">
          <PanelHead title="PURCHASE ORDER" id="po-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {poErrorMessage(
                detailQuery.error,
                "THE PURCHASE ORDER COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/purchase-orders">
                [ BACK TO PURCHASE ORDERS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? "NEW PURCHASE ORDER";
  const subtitleParts = [
    "PURCHASE ORDER",
    detail ? statusLabel(detail.status) : intendedStatus === 10 ? "PLANNED" : "ENTERED",
    detail?.warehouse_code ?? warehouseNameFor(warehouses, warehouseId),
    detail?.currency_code ?? "GBP",
  ].filter(Boolean);
  const liveSupplier = supplierId ? supplierById.get(supplierId) : undefined;
  const supplierDisplay = liveSupplier
    ? supplierLabel(liveSupplier)
    : supplierId && detail && detail.supplier_id === supplierId
      ? (detail.supplier_name ?? "")
      : supplierId && suppliersQuery.isPending
        ? "LOADING ..."
        : "";
  const warehouseFallback =
    warehouseId &&
    !warehouses.some((row) => row.id === warehouseId) &&
    detail?.warehouse_id === warehouseId
      ? { id: warehouseId, code: detail.warehouse_code ?? "", name: detail.warehouse_name ?? "" }
      : null;
  const termFallback =
    paymentTermId &&
    !paymentTerms.some((row) => row.id === paymentTermId) &&
    detail?.payment_term_id === paymentTermId
      ? { id: paymentTermId, code: detail.payment_term_code ?? "", name: "" }
      : null;

  const auditEntries: Array<{ label: string; when: string; actor: string | null }> = [];
  if (detail) {
    if (detail.closed_at) {
      auditEntries.push({ label: "CLOSED", when: detail.closed_at, actor: detail.closed_by });
    }
    if (detail.cancelled_at) {
      auditEntries.push({
        label: "CANCELLED",
        when: detail.cancelled_at,
        actor: detail.cancelled_by,
      });
    }
    if (detail.confirmed_at) {
      auditEntries.push({
        label: "CONFIRMED",
        when: detail.confirmed_at,
        actor: detail.confirmed_by,
      });
    }
    auditEntries.push({ label: "CREATED", when: detail.created_at, actor: detail.created_by });
  }

  const chargesPanelLines = pickedLines.map((line) => {
    const product = productById.get(line.productId);
    const typeCode = product?.type_code ?? line.productTypeCode;
    const isStock = typeCode
      ? !NON_STOCK_PRODUCT_TYPE_CODES.has(typeCode.toUpperCase())
      : undefined;
    return {
      productId: line.productId,
      quantityStock: isStock ? line.quantity.trim() || "0" : "0",
      ...(isStock !== undefined ? { isStock } : {}),
    };
  });

  const confirmEnabled =
    assessment.strictOk && (!toggleVisible || intendedStatus === 20);

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle={subtitleParts.join(" · ")}
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "PURCHASE ORDERS", to: "/purchasing/purchase-orders" },
          { label: detail?.document_number ?? "NEW PO" },
        ]}
        unsaved={editable && isDirty}
        actions={
          <>
            {detail ? (
              <span className="doc-status-line">
                <StatusPill tone={statusTone(detail.status)} done={detail.status === 50}>
                  {statusLabel(detail.status)}
                </StatusPill>
              </span>
            ) : null}
            <Link className="btn" to="/purchasing/purchase-orders">
              [ BACK ]
            </Link>
            {!isNew && detail && canCreate ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCopy()}
              >
                {busyAction === "COPY" ? "[ COPYING ... ]" : "[ COPY ]"}
              </Button>
            ) : null}
            {canPrint && detail ? (
              <>
                <label className="sr-only" htmlFor="po-document-template">
                  Document template
                </label>
                <Select
                  id="po-document-template"
                  aria-label="Document template"
                  value={documentTemplateId}
                  disabled={documentTemplatesQuery.isPending}
                  onChange={(event) => {
                    documentTemplateTouchedRef.current = true;
                    setDocumentTemplateId(event.target.value);
                  }}
                >
                  {documentTemplates.length === 0 ? (
                    <option value="">NO ACTIVE TEMPLATE</option>
                  ) : null}
                  {documentTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                      {template.supplier_id
                        ? template.is_default
                          ? " (supplier default)"
                          : " (supplier)"
                        : template.is_default
                          ? " (standard default)"
                          : ""}
                    </option>
                  ))}
                </Select>
                <Button
                  type="button"
                  onClick={() =>
                    void navigate({
                      to: "/purchasing/purchase-orders/$purchaseOrderId/print",
                      params: { purchaseOrderId: detail.id },
                      search: {
                        template_id: documentTemplateId || undefined,
                      },
                    })
                  }
                >
                  [ PRINT ]
                </Button>
                <Button
                  type="button"
                  disabled={pdfBusy}
                  onClick={() => void handleDownloadPdf()}
                >
                  {pdfBusy ? "[ PDF ... ]" : "[ PDF ]"}
                </Button>
              </>
            ) : null}
            {showReceiveAction && detail ? (
              <Link
                className="btn btn-primary"
                to="/purchasing/goods-receipts/new"
                search={{ purchaseOrderId: detail.id }}
              >
                [ RECEIVE GOODS ]
              </Link>
            ) : null}
            {showInvoiceAction && detail ? (
              <Link
                className="btn"
                to="/purchasing/purchase-invoices/new"
                search={{ purchaseOrderId: detail.id }}
              >
                [ RECORD INVOICE ]
              </Link>
            ) : null}
            {showCloseOrderAction ? (
              <Button
                type="button"
                variant="danger"
                disabled={busyAction !== null}
                onClick={() => {
                  setCloseError(null);
                  setCloseTarget({ type: "order" });
                }}
              >
                [ CLOSE SHORT ]
              </Button>
            ) : null}
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={handleSave}
              >
                {busyAction === "SAVE" ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : null}
            {showConfirmAsAction ? (
              <Button
                type="button"
                variant="primary"
                disabled={!confirmEnabled || busyAction !== null}
                onClick={() => void handleConfirm()}
              >
                {busyAction === "CONFIRM" ? "[ CONFIRMING ... ]" : "[ CONFIRM ]"}
              </Button>
            ) : null}
            {showCancelAction ? (
              <Button
                type="button"
                variant="danger"
                disabled={busyAction !== null}
                onClick={() => {
                  setCancelError(null);
                  setCancelOpen(true);
                }}
              >
                [ CANCEL ]
              </Button>
            ) : null}
          </>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          [!] {formError}
          {hintVisible ? (
            <p>Switch to Planned to save incomplete work.</p>
          ) : null}
        </div>
      ) : null}
      {pdfError ? (
        <div className="error-state" role="alert" data-testid="po-pdf-error">
          [!] {pdfError}
        </div>
      ) : null}

      <WorkflowStrip steps={workflowSteps} label="Purchase order workflow" />

      <div className="document-layout">
        <div className="stack">
          <section className="form-section" aria-labelledby="po-header-title">
            <div className="form-section-head">
              <span className="ordinal">01</span>
              <h2 id="po-header-title">ORDER HEADER</h2>
              <span className="panel-meta">
                {detail?.warehouse_code ?? "GBP"}
              </span>
            </div>
            <div className="form-grid">
              <LookupField
                id="po-supplier"
                label="SUPPLIER"
                required={toggleVisible ? intendedStatus >= 20 : status === 30}
                value={supplierDisplay}
                placeholder="SELECT SUPPLIER"
                disabled={!editable}
                hint="ACTIVE SUPPLIERS ONLY · PICKED, NEVER TYPED"
                onBrowse={() => setSupplierPickerOpen(true)}
                onClear={
                  editable
                    ? () => {
                        setSupplierId("");
                        setIsDirty(true);
                      }
                    : undefined
                }
              />
              <Field
                label="WAREHOUSE"
                htmlFor="po-warehouse"
                required={toggleVisible ? intendedStatus >= 20 : status === 30}
              >
                <Select
                  id="po-warehouse"
                  aria-label="Warehouse"
                  disabled={!editable}
                  value={warehouseId}
                  onChange={(event) => handleWarehouseChange(event.target.value)}
                >
                  <option value="">SELECT WAREHOUSE</option>
                  {warehouseFallback ? (
                    <option value={warehouseFallback.id}>
                      {warehouseFallback.code}
                      {warehouseFallback.name ? ` · ${warehouseFallback.name}` : ""}
                    </option>
                  ) : null}
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} · {warehouse.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="ORDER DATE" htmlFor="po-order-date" required>
                <Input
                  id="po-order-date"
                  type="date"
                  aria-label="Order date"
                  disabled={!editable}
                  value={orderDate}
                  onChange={(event) => {
                    setOrderDate(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <Field
                label="EXPECTED"
                htmlFor="po-expected"
                hint="APPLIED TO NEW LINES ONLY"
              >
                <Input
                  id="po-expected"
                  type="date"
                  aria-label="Expected date"
                  disabled={!editable}
                  value={headerExpectedDate}
                  onChange={(event) => {
                    setHeaderExpectedDate(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <Field label="BUYER" htmlFor="po-buyer">
                <Input
                  id="po-buyer"
                  readOnly
                  disabled
                  value={buyerLabel ?? detail?.created_by ?? ""}
                />
              </Field>
              <Field label="CURRENCY" htmlFor="po-currency">
                <Input id="po-currency" readOnly disabled value={detail?.currency_code ?? "GBP"} />
              </Field>
              <Field label="TERMS" htmlFor="po-terms">
                <Select
                  id="po-terms"
                  aria-label="Payment terms"
                  disabled={!editable}
                  value={paymentTermId}
                  onChange={(event) => {
                    termsTouchedRef.current = true;
                    setPaymentTermId(event.target.value);
                    setIsDirty(true);
                  }}
                >
                  <option value="">—</option>
                  {termFallback ? (
                    <option value={termFallback.id}>{termFallback.code}</option>
                  ) : null}
                  {paymentTerms.map((term) => (
                    <option key={term.id} value={term.id}>
                      {term.code} · {term.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="REFERENCE" htmlFor="po-reference">
                <Input
                  id="po-reference"
                  aria-label="Reference"
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={reference}
                  placeholder="E.G. REQ-2026-0412"
                  onChange={(event) => {
                    setReference(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              {toggleVisible ? (
                <Field label="STATUS" htmlFor="po-status-toggle">
                  <SegmentedControl
                    label="Purchase order status"
                    options={[
                      { value: "10", label: "PLANNED" },
                      { value: "20", label: "ENTERED" },
                    ]}
                    value={String(intendedStatus)}
                    onChange={(value) => {
                      setIntendedStatus(value === "10" ? 10 : 20);
                      setIsDirty(true);
                    }}
                  />
                </Field>
              ) : null}
            </div>
          </section>

          <Panel aria-labelledby="po-lines-title">
            <PanelHead
              title="ORDER LINES"
              id="po-lines-title"
              meta={`${String(assessment.pickedCount).padStart(2, "0")} LINES`}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table">
                <caption className="sr-only">
                  Purchase order lines with SKU, description, quantity, unit
                  cost, discount, line total, expected date and VAT.
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="col-sku">SKU</th>
                    <th scope="col">DESCRIPTION</th>
                    <th scope="col" className="num col-qty">QTY</th>
                    <th scope="col" className="col-uom">UOM</th>
                    <th scope="col" className="num col-unit">UNIT COST</th>
                    <th scope="col" className="num col-disc">DISC %</th>
                    <th scope="col" className="num col-total">LINE TOTAL</th>
                    <th scope="col">EXPECTED</th>
                    <th scope="col">VAT</th>
                    {readOnly ? (
                      <>
                        <th scope="col" className="num">RECEIVED</th>
                        <th scope="col" className="num">INVOICED</th>
                        <th scope="col" className="num">CLOSED</th>
                        <th scope="col" className="num">OPEN</th>
                      </>
                    ) : null}
                    {showLineCloseAction ? (
                      <th scope="col" className="col-remove">CLOSE</th>
                    ) : null}
                    {activeDimensions.length > 0 ? (
                      <th scope="col" className="col-dimensions">DIMENSIONS</th>
                    ) : null}
                    {editable ? (
                      <th scope="col" className="col-remove">LINE</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => {
                    const product = line.productId
                      ? productById.get(line.productId)
                      : undefined;
                    const qtyError = Boolean(assessment.lineQuantityError[index]);
                    const costError = Boolean(assessment.lineCostError[index]);
                    const discError = Boolean(assessment.lineDiscountError[index]);
                    const expectedError = Boolean(assessment.lineExpectedError[index]);
                    const openQtyRaw = subtractDecimalStrings(
                      subtractDecimalStrings(
                        line.quantity,
                        line.quantityReceived,
                      ),
                      line.quantityClosed,
                    );
                    // Over-receipt can drive the remainder negative; the
                    // open quantity never displays below zero.
                    const openQty =
                      compareDecimalStrings(openQtyRaw, "0") > 0
                        ? openQtyRaw
                        : "0";
                    const resolvedVat = resolveVatForLine(line);
                    const vatLabel = line.vatRatePct
                      ? `${resolvedVat?.code ?? vatCodeById.get(line.vatCodeId ?? "")?.code ?? "—"} · ${trimDecimalZeros(line.vatRatePct)}%`
                      : (resolvedVat?.code ?? "—");
                    const uomLabel =
                      product?.uom_id
                        ? (uomById.get(product.uom_id)?.code ?? line.uomCode)
                        : line.uomCode;
                    return (
                      <tr key={line.key} className={qtyError ? "is-invalid" : undefined}>
                        <td className="col-sku">
                          {editable ? (
                            <div className="lookup-control">
                              <Input
                                id={`po-line-${index}-sku`}
                                aria-label={`SKU for line ${index + 1}`}
                                readOnly
                                value={
                                  product
                                    ? product.sku
                                    : line.productSku
                                }
                                placeholder="SELECT PRODUCT"
                                onClick={() => setProductPickerIndex(index)}
                              />
                              <Button
                                type="button"
                                size="sm"
                                aria-label={`Browse product for line ${index + 1}`}
                                onClick={() => setProductPickerIndex(index)}
                              >
                                [ ... ]
                              </Button>
                            </div>
                          ) : (
                            <span className="sku">
                              {product?.sku ?? line.productSku ?? "—"}
                            </span>
                          )}
                        </td>
                        <td className="desc">
                          {product?.description ?? line.productDescription}
                        </td>
                        <td className="num col-qty">
                          {editable ? (
                            <>
                              <Input
                                id={`po-line-${index}-quantity`}
                                aria-label={`Quantity for line ${index + 1}`}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={line.quantity}
                                autoComplete="off"
                                placeholder="0"
                                aria-invalid={qtyError ? true : undefined}
                                onChange={(event) =>
                                  updateLine(index, { quantity: event.target.value })
                                }
                              />
                              {qtyError ? (
                                <p className="field-error">[!] QTY MUST BE &gt; 0</p>
                              ) : null}
                            </>
                          ) : (
                            formatQuantity(line.quantity)
                          )}
                        </td>
                        <td className="col-uom">{uomLabel || "—"}</td>
                        <td className="num col-unit">
                          {editable ? (
                            <Input
                              id={`po-line-${index}-unit-cost`}
                              aria-label={`Unit cost for line ${index + 1}`}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={line.unitCost}
                              autoComplete="off"
                              placeholder="0.00"
                              aria-invalid={costError ? true : undefined}
                              onChange={(event) =>
                                updateLine(index, { unitCost: event.target.value })
                              }
                            />
                          ) : (
                            formatMoneyGBP(line.unitCost)
                          )}
                        </td>
                        <td className="num col-disc">
                          {editable ? (
                            <Input
                              id={`po-line-${index}-discount`}
                              aria-label={`Discount percent for line ${index + 1}`}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={line.discountPercent}
                              autoComplete="off"
                              placeholder="0"
                              aria-invalid={discError ? true : undefined}
                              onChange={(event) =>
                                updateLine(index, {
                                  discountPercent: event.target.value,
                                })
                              }
                            />
                          ) : (
                            trimDecimalZeros(line.discountPercent)
                          )}
                        </td>
                        <td
                          className="num col-total"
                          data-testid={`po-line-total-${index}`}
                        >
                          {formatMoneyGBP(
                            lineNetAmount(
                              line.quantity,
                              line.unitCost,
                              line.discountPercent,
                            ),
                          )}
                        </td>
                        <td>
                          {editable ? (
                            <Input
                              id={`po-line-${index}-expected`}
                              type="date"
                              aria-label={`Expected date for line ${index + 1}`}
                              value={line.expectedDate}
                              aria-invalid={expectedError ? true : undefined}
                              onChange={(event) =>
                                updateLine(index, {
                                  expectedDate: event.target.value,
                                })
                              }
                            />
                          ) : (
                            line.expectedDate || "—"
                          )}
                        </td>
                        <td>{vatLabel}</td>
                        {readOnly ? (
                          <>
                            <td className="num">
                              {formatQuantity(line.quantityReceived)}
                            </td>
                            <td className="num">
                              {formatQuantity(line.quantityInvoiced)}
                            </td>
                            <td className="num">
                              {formatQuantity(line.quantityClosed)}
                            </td>
                            <td
                              className="num"
                              data-testid={`po-open-qty-${index}`}
                            >
                              {formatQuantity(openQty)}
                            </td>
                          </>
                        ) : null}
                        {showLineCloseAction ? (
                          <td className="col-remove">
                            {compareDecimalStrings(openQty, "0") > 0 ? (
                              <Button
                                type="button"
                                size="sm"
                                aria-label={`Close line ${index + 1} short`}
                                onClick={() => {
                                  setCloseError(null);
                                  setCloseTarget({ type: "line", index });
                                }}
                              >
                                [ CLOSE ]
                              </Button>
                            ) : (
                              "—"
                            )}
                          </td>
                        ) : null}
                        {activeDimensions.length > 0 ? (
                          <td className="col-dimensions">
                            <div className="dimension-cell">
                              {activeDimensions.map((dimension) => {
                                const values =
                                  dimensionValuesById.get(dimension.id) ?? [];
                                const activeValues = values.filter(
                                  (row) => row.is_active,
                                );
                                const selectedId =
                                  line.dimensions[dimension.id] ?? "";
                                const selectedValue = values.find(
                                  (row) => row.id === selectedId,
                                );
                                const selectId = `po-line-${index}-dimension-${dimension.code}`;
                                return (
                                  <Fragment key={dimension.id}>
                                    <span className="dimension-control">
                                      <label className="sr-only" htmlFor={selectId}>
                                        {dimension.code}
                                      </label>
                                      <Select
                                        id={selectId}
                                        aria-label={`${dimension.name} (${dimension.code}) for line ${index + 1}`}
                                        disabled={!editable}
                                        value={selectedId}
                                        onChange={(event) =>
                                          updateLine(index, {
                                            dimensions: {
                                              ...line.dimensions,
                                              [dimension.id]: event.target.value,
                                            },
                                          })
                                        }
                                      >
                                        <option value="">NOT SET</option>
                                        {selectedValue && !selectedValue.is_active ? (
                                          <option value={selectedValue.id}>
                                            {selectedValue.code} · {selectedValue.name}{" "}
                                            (INACTIVE)
                                          </option>
                                        ) : null}
                                        {activeValues.map((row) => (
                                          <option key={row.id} value={row.id}>
                                            {row.code} · {row.name}
                                          </option>
                                        ))}
                                      </Select>
                                    </span>
                                    {selectedValue ? (
                                      <span className="cell-sub dimension-chip">
                                        {dimension.code}={selectedValue.code}
                                      </span>
                                    ) : null}
                                  </Fragment>
                                );
                              })}
                            </div>
                          </td>
                        ) : null}
                        {editable ? (
                          <td className="col-remove">
                            <Button
                              type="button"
                              size="sm"
                              aria-label={`Remove line ${index + 1}`}
                              onClick={() => requestRemoveLine(index)}
                            >
                              [ X ]
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                {editable ? (
                  <Button type="button" onClick={addLine}>
                    [ ADD LINE ]
                  </Button>
                ) : null}
                <p className="doc-summary-note">
                  <strong>
                    {String(assessment.pickedCount).padStart(2, "0")}
                  </strong>{" "}
                  LINES · ALL PRICES GBP
                </p>
                {showReceivingProgress && detail ? (
                  <p className="doc-summary-note" data-testid="po-received-pct">
                    RECEIVING PROGRESS: RECEIVED{" "}
                    {formatReceivedPercent(detail.received_pct).label} ·{" "}
                    {formatQuantity(
                      sumDecimalStrings(
                        lines.map((line) => line.quantityReceived),
                      ),
                    )}{" "}
                    RECEIVED ·{" "}
                    {formatQuantity(
                      sumDecimalStrings(lines.map((line) => line.quantityClosed)),
                    )}{" "}
                    CLOSED SHORT
                  </p>
                ) : null}
                {showInvoicingProgress ? (
                  <p className="doc-summary-note" data-testid="po-invoiced-progress">
                    INVOICING PROGRESS: INVOICED{" "}
                    {formatQuantity(invoicingTotals.invoiced)} · REMAINING TO
                    INVOICE {formatQuantity(invoicingTotals.remaining)}
                  </p>
                ) : null}
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>SUBTOTAL</dt>
                    <dd data-testid="po-subtotal">{formatMoneyGBP(shownSubtotal)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>VAT</dt>
                    <dd data-testid="po-vat">
                      {shownVat === null ? "—" : formatMoneyGBP(shownVat)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>CHARGES NET</dt>
                    <dd data-testid="po-charges-net">
                      {formatMoneyGBP(shownChargesNet)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>VAT ON CHARGES</dt>
                    <dd data-testid="po-charges-vat">
                      {formatMoneyGBP(shownChargesVat)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>TOTAL</dt>
                    <dd data-testid="po-grand-total">
                      {shownGrand === null ? "—" : formatMoneyGBP(shownGrand)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          <SharedChargesPanel
            side="PURCHASE"
            lines={chargesPanelLines}
            documentDate={orderDate || undefined}
            value={charges}
            onChange={(next) => {
              setCharges(next);
              setIsDirty(true);
            }}
            canEdit={editable}
            canOverride={canOverrideCharges}
            ordinal="03"
          />
        </div>

        <aside className="rail" aria-label="Purchase order rail">
          {editable ? (
            <Panel aria-labelledby="po-checks-title">
              <PanelHead title="DOCUMENT CHECKS" id="po-checks-title" meta="LIVE" />
              <PanelBody>
                <ul className="checks-list">
                  {[
                    { label: "SUPPLIER", ok: assessment.supplierOk },
                    { label: "LINES", ok: assessment.linesOk },
                    { label: "QUANTITIES", ok: assessment.quantitiesOk },
                    { label: "EXPECTED DATES", ok: assessment.expectedOk },
                  ].map((check) => (
                    <li
                      key={check.label}
                      className={check.ok ? "check-ok" : "check-warn"}
                    >
                      <StatusDot tone={check.ok ? "bright" : "faint"} />
                      <span className="check-label">{check.label}</span>
                      <span className="check-value">
                        {check.ok ? "OK" : "ERROR"}
                      </span>
                    </li>
                  ))}
                </ul>
                {!assessment.strictOk &&
                ((toggleVisible && intendedStatus >= 20) || status === 30) ? (
                  <p className="checks-note">CONFIRM BLOCKED WHILE ERRORS EXIST</p>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="po-supplier-card-title">
            <PanelHead title="SUPPLIER" id="po-supplier-card-title" meta="PARTNER" />
            <PanelBody>
              <p className="rail-name">
                {liveSupplier?.name ?? detail?.supplier_name ?? "—"}
              </p>
              <dl>
                <div className="kv">
                  <dt>CONTACT</dt>
                  <dd>{liveSupplier?.email ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>PHONE</dt>
                  <dd>{liveSupplier?.phone ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>TERMS</dt>
                  <dd>{termLabel(paymentTermId || detail?.payment_term_id || null)}</dd>
                </div>
                <div className="kv">
                  <dt>LOCATION</dt>
                  <dd>
                    {[
                      liveSupplier?.city ?? detail?.supplier_city,
                      liveSupplier?.postcode ?? detail?.supplier_postcode,
                    ]
                      .filter(Boolean)
                      .join(" ") || "—"}
                  </dd>
                </div>
              </dl>
              {supplierId ? (
                <Link
                  className="row-link"
                  to="/master-data/suppliers/$supplierId"
                  params={{ supplierId }}
                >
                  [ VIEW SUPPLIER ]
                </Link>
              ) : null}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="po-related-title">
            <PanelHead title="RELATED DOCUMENTS" id="po-related-title" meta="P2P" />
            <PanelBody>
              {canViewReceipts && relatedReceipts.length > 0 ? (
                relatedReceipts.map((receipt) => (
                  <p key={receipt.id}>
                    <Link
                      className="row-link"
                      to="/purchasing/goods-receipts/$goodsReceiptId"
                      params={{ goodsReceiptId: receipt.id }}
                    >
                      [ {receipt.document_number} ·{" "}
                      {grnStatusLabel(receipt.status)} ]
                    </Link>
                  </p>
                ))
              ) : (
                <p className="cell-sub">[ NONE ]</p>
              )}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="po-audit-title">
            <PanelHead title="AUDIT TRAIL" id="po-audit-title" meta="EVENTS" />
            <PanelBody>
              {auditEntries.length === 0 ? (
                <p className="cell-sub">[ NONE ]</p>
              ) : (
                <dl>
                  {auditEntries.map((entry) => (
                    <div className="kv" key={entry.label}>
                      <dt>{entry.label}</dt>
                      <dd>
                        {formatTimestamp(entry.when)}
                        {entry.actor ? ` · ${entry.actor}` : ""}
                      </dd>
                    </div>
                  ))}
                  {detail?.cancel_reason ? (
                    <div className="kv">
                      <dt>CANCEL REASON</dt>
                      <dd>{detail.cancel_reason}</dd>
                    </div>
                  ) : null}
                </dl>
              )}
            </PanelBody>
          </Panel>

          {detail ? (
            <AttachmentsPanel
              recordType="purchase_order"
              recordId={detail.id}
              canUpload={editable}
            />
          ) : null}
        </aside>
      </div>

      <EntityPicker
        open={supplierPickerOpen}
        title="SELECT SUPPLIER"
        searchLabel="Search suppliers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active suppliers that purchase orders can be raised against."
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={supplierPickerColumns(termLabel)}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? "THE SUPPLIER LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={supplierId ? [supplierId] : []}
        emptyMessage="NO ACTIVE SUPPLIERS"
        onSelect={(row) => handleSupplierSelect(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />

      <EntityPicker
        open={productPickerIndex !== null}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Active products that can be ordered."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: "SKU",
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: "PRODUCT",
            render: (row: ProductRecord) => row.description,
          },
          {
            key: "status",
            header: "STATUS",
            render: (row: ProductRecord) => (row.is_active ? "ACTIVE" : "INACTIVE"),
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={
          productPickerIndex !== null && lines[productPickerIndex]?.productId
            ? [lines[productPickerIndex].productId]
            : []
        }
        emptyMessage="NO ACTIVE PRODUCTS"
        onSelect={(row) => handleProductSelect(row)}
        onClose={() => setProductPickerIndex(null)}
      />

      <ConfirmDialog
        open={removeIndex !== null}
        title="REMOVE LINE"
        description={
          removeIndex !== null
            ? `LINE ${removeIndex + 1}${lines[removeIndex]?.productSku ? ` · ${lines[removeIndex].productSku}` : ""} WILL BE REMOVED. THIS CANNOT BE UNDONE BEFORE SAVING.`
            : undefined
        }
        confirmLabel="[ REMOVE ]"
        onConfirm={() => {
          if (removeIndex !== null) {
            actuallyRemoveLine(removeIndex);
          }
        }}
        onClose={() => setRemoveIndex(null)}
      />

      {detail ? (
        <ReasonDialog
          open={closeTarget !== null}
          title="CLOSE SHORT"
          subject={
            closeTarget?.type === "line"
              ? `${detail.document_number} · LINE ${closeTarget.index + 1}${lines[closeTarget.index]?.productSku ? ` · ${lines[closeTarget.index].productSku}` : ""}`
              : `${detail.document_number} · ${statusLabel(detail.status)}`
          }
          note="THE OPEN QUANTITY IS CLOSED SHORT AND CANNOT BE RECEIVED AGAIN. THE ORDER MAY MOVE TO CLOSED."
          confirmLabel="[ CLOSE SHORT ]"
          busyLabel="[ CLOSING ... ]"
          busy={closeBusy}
          error={closeError}
          onConfirm={(reason) => void handleCloseConfirm(reason)}
          onClose={() => {
            if (!closeBusy) {
              setCloseTarget(null);
              setCloseError(null);
            }
          }}
        />
      ) : null}

      {detail ? (
        <ReasonDialog
          open={cancelOpen}
          title="CANCEL PURCHASE ORDER"
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note="THE ORDER BECOMES CANCELLED AND CANNOT BE EDITED. CONFIRMED ON-ORDER QUANTITIES ARE RELEASED."
          confirmLabel="[ CANCEL ORDER ]"
          busyLabel="[ CANCELLING ... ]"
          busy={cancelBusy}
          error={cancelError}
          onConfirm={(reason) => void handleCancelConfirm(reason)}
          onClose={() => {
            if (!cancelBusy) {
              setCancelOpen(false);
              setCancelError(null);
            }
          }}
        />
      ) : null}
    </>
  );
}

function warehouseNameFor(
  warehouses: Array<{ id: string; code: string }>,
  warehouseId: string,
): string | undefined {
  return warehouses.find((row) => row.id === warehouseId)?.code;
}

function addDaysToISODate(dateISO: string, days: number): string {
  const date = new Date(`${dateISO}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
