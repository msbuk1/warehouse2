import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { WorkflowStrip, type WorkflowStep } from "@/components/ui/workflow-strip";
import { duplicateLineAt } from "@/lib/copy-line";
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
  formatDate,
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
import { DimensionLineModal } from "@/features/ledger/dimension-line-modal";
import {
  countSetDimensions,
  dimensionValuesDiffer,
} from "@/features/ledger/dimension-line-modal-utils";
import {
  downloadPdfBlob,
  generatePurchaseOrderPdf,
} from "@/features/documents/api";
import { activeTemplatesQueryOptions } from "@/features/documents/queries";
import type { IncotermValues } from "@/features/partners/api";
import {
  cleanIncoterm,
  incotermLabel,
  incotermOf,
  NO_INCOTERM,
} from "@/features/partners/incoterm";
import { IncotermFields } from "@/features/partners/incoterm-fields";
import type { ProductRecord } from "@/lib/api/catalog";
import type { ApiResult } from "@/lib/api/client";
import { t, tn, tx } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import {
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
  isPriceFindable,
  priceToSend,
  typedPrice,
  useFindPrices,
  type PricedLine,
} from "./purchase-price";
import { PriceSourceNote } from "./price-source-note";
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
  quantityWarning,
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
  supplierLinesQueryOptions,
  updatePurchaseOrderAndInvalidate,
} from "./queries";

export interface PurchaseOrderFormPageProps {
  purchaseOrderId?: string;
  /** `purchasing:order:create` — shows Copy on an existing order. */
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

interface DraftLine extends PricedLine {
  /** What a saved line took from the supplier item, and for which product. */
  taken: {
    productId: string;
    supplierPartNumber: string | null;
    incoterm: IncotermValues;
  } | null;
  productSku: string;
  productDescription: string;
  productTypeCode: string;
  uomCode: string;
  quantity: string;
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

/** Fresh draft-line identity; every line key and every copy gets its own. */
function nextLineKey(): string {
  draftLineCounter += 1;
  return `po-line-${draftLineCounter}`;
}

function blankLine(expectedDate: string): DraftLine {
  return {
    key: nextLineKey(),
    id: null,
    productId: "",
    productSku: "",
    productDescription: "",
    productTypeCode: "",
    uomCode: "",
    quantity: "",
    ...typedPrice(""),
    taken: null,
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
  return {
    key: nextLineKey(),
    id: line.id,
    productId: line.product_id,
    productSku: line.product_sku,
    productDescription: line.product_description,
    productTypeCode: line.product_type_code,
    uomCode: line.uom_code,
    quantity: line.quantity,
    unitCost: line.unit_cost,
    priceSource: line.price_source,
    priceOrderNumber: null,
    findPrice: false,
    taken: {
      productId: line.product_id,
      supplierPartNumber: line.supplier_part_number,
      incoterm: incotermOf(line),
    },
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
  const [headerExpectedDate, setHeaderExpectedDate] = useState("");
  const [paymentTermId, setPaymentTermId] = useState("");
  const [incoterm, setIncoterm] = useState<IncotermValues>(NO_INCOTERM);
  const [reference, setReference] = useState("");
  const [intendedStatus, setIntendedStatus] = useState<10 | 20>(20);
  const [lines, setLines] = useState<DraftLine[]>(() => [blankLine("")]);
  const [charges, setCharges] = useState<DocumentChargeSnapshot[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);
  const [productPickerIndex, setProductPickerIndex] = useState<number | null>(null);
  // Issue 46: line dimensions edit in the shared pop-out modal; the line
  // behind the button is the only state kept here.
  const [dimensionsLineIndex, setDimensionsLineIndex] = useState<number | null>(
    null,
  );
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
  // Until the buyer changes them, the server decides the delivery terms.
  const incotermTouchedRef = useRef(false);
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
      setIncoterm(incotermOf(data));
      incotermTouchedRef.current = false;
      setReference(draft.reference);
      setHeaderExpectedDate(draft.headerExpectedDate);
      setLines(
        EDITABLE_STATUSES.includes(data.status) && draft.lines.length === 0
          ? [blankLine(draft.headerExpectedDate)]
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

  const supplierLinesQuery = useQuery({
    ...supplierLinesQueryOptions({
      supplier_id: supplierId,
      product_ids: [
        ...new Set(lines.map((line) => line.productId).filter(Boolean)),
      ].sort(),
      warehouse_id: warehouseId || null,
      order_date: orderDate || null,
    }),
    ...(editable ? {} : { enabled: false }),
  });
  const supplierLineByProduct = useMemo(
    () => new Map((supplierLinesQuery.data ?? []).map((row) => [row.product_id, row])),
    [supplierLinesQuery.data],
  );
  /** The date the server fills in when the buyer leaves it blank. */
  const leadTimeDate = useCallback(
    (line: DraftLine) =>
      line.expectedDate ? "" : (supplierLineByProduct.get(line.productId)?.expected_date ?? ""),
    [supplierLineByProduct],
  );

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
          expectedDate: line.expectedDate || leadTimeDate(line),
        })),
      }),
    [supplierId, warehouseId, lines, leadTimeDate],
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
            ? t("purchasing.not-sent", "Not sent")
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
    throw new Error(t(
      "common.the-record-etag-is-not-available-reload",
      "The record ETag is not available. Reload the record and try again.",
    ));
  };

  // Payload builders ----------------------------------------------------------
  const buildLinePayloads = (mode: "strict" | "planned") => {
    // A Planned order may leave out unfinished new lines. A saved line that lost
    // its price is still sent, so the server refuses it instead of deleting it.
    const source =
      mode === "planned"
        ? pickedLines.filter(
            (line) =>
              isStructurallyValidLine(line) ||
              (line.id && line.unitCost.trim() === "" && isPositiveQuantity(line.quantity)),
          )
        : pickedLines;
    return source.map((line) => {
      const dimensions = Object.fromEntries(
        Object.entries(line.dimensions).filter(([, value]) => value),
      );
      return {
        ...(line.id ? { id: line.id } : {}),
        product_id: line.productId,
        quantity: line.quantity.trim() || "0",
        // Without a supplier nothing can be found, so the price shown is sent.
        unit_cost: supplierId ? priceToSend(line) : line.unitCost.trim() || null,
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
    ...(incotermTouchedRef.current ? cleanIncoterm(incoterm) : {}),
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
      throw new Error(t("purchasing.the-purchase-order-is-not-loaded", "The purchase order is not loaded."));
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
          ? t("purchasing.purchase-order-planned", "Purchase order planned.")
          : saved.status === 30
            ? t("purchasing.purchase-order-saved", "Purchase order saved.")
            : t("purchasing.purchase-order-entered", "Purchase order entered."),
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
          : poErrorMessage(error, t("purchasing.the-purchase-order-could-not-be-saved", "The purchase order could not be saved.")),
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
        t(
          "purchasing.order-copied-new-draft-document-number-opened",
          "Order copied. New draft {documentNumber} opened.",
          { documentNumber: copied.data.document_number },
        ),
      );
      void navigate({
        to: "/purchasing/purchase-orders/$purchaseOrderId",
        params: { purchaseOrderId: copied.data.id },
      });
    } catch (error) {
      setFormError(
        error instanceof Error && !("status" in error)
          ? error.message
          : poErrorMessage(error, t(
            "purchasing.the-purchase-order-could-not-be-copied",
            "The purchase order could not be copied.",
          )),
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
      showToast(t("purchasing.purchase-order-confirmed", "Purchase order confirmed."));
    } catch (error) {
      setFormError(
        error instanceof Error && !("status" in error)
          ? error.message
          : poErrorMessage(error, t(
            "purchasing.the-purchase-order-could-not-be-confirmed",
            "The purchase order could not be confirmed.",
          )),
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
      showToast(t("purchasing.purchase-order-cancelled", "Purchase order cancelled."));
    } catch (error) {
      setCancelError(
        apiErrorMessage(error, t(
          "purchasing.the-purchase-order-could-not-be-cancelled",
          "The purchase order could not be cancelled.",
        )),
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
      showToast(t("purchasing.purchase-order-closed-short", "Purchase order closed short."));
    } catch (error) {
      setCloseError(
        apiErrorMessage(error, t(
          "purchasing.the-purchase-order-could-not-be-closed",
          "The purchase order could not be closed short.",
        )),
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
      showToast(t("purchasing.purchase-order-pdf-generated", "Purchase order PDF generated."));
    } catch (error) {
      setPdfError(
        poErrorMessage(error, t(
          "purchasing.the-purchase-order-pdf-could-not-be",
          "The purchase order PDF could not be generated.",
        )),
      );
    } finally {
      setPdfBusy(false);
    }
  };

  const goodsInInstructions =
    detail && detail.warehouse_id === (warehouseId || null)
      ? detail.goods_in_instructions
      : warehouses.find((row) => row.id === warehouseId)?.goods_in_instructions;

  // Line editing --------------------------------------------------------------
  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
  };

  const modalDimensionLine =
    dimensionsLineIndex !== null ? lines[dimensionsLineIndex] : undefined;

  const findPrices = useFindPrices(setLines, purchaseOrderId ?? null);

  const prefillDimensions = useCallback(
    async (lineKey: string, product: ProductRecord) => {
      if (activeDimensions.length === 0) return;
      try {
        const ownerRequests: Array<[DimensionOwnerType, string]> = [
          ["product", product.id],
          ["product_category", product.category_code],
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
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
    void findPrices([{ ...target, productId: product.id }], supplierId);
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
    if (!incotermTouchedRef.current) {
      setIncoterm(incotermOf(supplier ?? {}));
    }
    // A closed or part-received line is frozen with its price.
    void findPrices(
      lines.filter(
        (line) => Number(line.quantityReceived) <= 0 && Number(line.quantityClosed) <= 0,
      ),
      supplierIdToUse,
    );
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

  // Issue 63: copy a line through the shared behaviour — the duplicate lands
  // straight after the original, carries every value (product, quantity, cost,
  // discount, expected date, dimensions) and takes a fresh line key with no
  // server id, so saving writes it as a new line beside the original. From
  // there it is an ordinary draft: the same validation, permissions and
  // unsaved-changes flag as a line typed by hand. Received/invoiced counters
  // belong to the original row only, so the copy starts clear like blankLine().
  const copyLine = (index: number) => {
    const source = lines[index];
    if (!source) return;
    const copyKey = nextLineKey();
    setLines((current) =>
      duplicateLineAt(current, index, (line) => ({
        ...line,
        key: copyKey,
        id: null,
        taken: null,
        quantityReceived: "0",
        quantityClosed: "0",
        quantityInvoiced: "0",
        dimensions: { ...line.dimensions },
        // A price nobody recorded a source for counts as typed on a new line.
        ...(isPriceFindable(line) ? {} : typedPrice(line.unitCost)),
      })),
    );
    void findPrices([{ ...source, key: copyKey }], supplierId);
    // Copying carried values marks the form unsaved exactly as typing them
    // would; copying a blank line mirrors Add line and leaves it clean.
    if (
      source.productId ||
      source.quantity.trim() ||
      source.unitCost.trim()
    ) {
      setIsDirty(true);
    }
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
          title={t("common.purchase-order", "Purchase order")}
          subtitle={t("purchasing.loading-purchase-order", "Loading purchase order")}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.purchase-orders", "Purchase orders"), to: "/purchasing/purchase-orders" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("purchasing.loading-purchase-order", "Loading purchase order")}</strong>
          {t("purchasing.reading-the-order", "Reading the order.")}
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title={t("common.purchase-order", "Purchase order")}
          subtitle={t(
            "purchasing.the-purchase-order-could-not-be-loaded-2",
            "The purchase order could not be loaded",
          )}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.purchase-orders", "Purchase orders"), to: "/purchasing/purchase-orders" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="po-load-error-title">
          <PanelHead title={t("common.purchase-order", "Purchase order")} id="po-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {poErrorMessage(
                detailQuery.error,
                t(
                  "purchasing.the-purchase-order-could-not-be-loaded",
                  "The purchase order could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/purchase-orders">
                {t("purchasing.back-to-purchase-orders", "Back to purchase orders")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? t("purchasing.new-purchase-order", "New purchase order");
  const subtitleParts = [
    t("common.purchase-order", "Purchase order"),
    detail ? statusLabel(detail.status) : statusLabel(intendedStatus === 10 ? 10 : 20),
    detail?.warehouse_code ?? warehouseNameFor(warehouses, warehouseId),
    detail?.currency_code ?? "GBP",
  ].filter(Boolean);
  const liveSupplier = supplierId ? supplierById.get(supplierId) : undefined;
  const supplierDisplay = liveSupplier
    ? supplierLabel(liveSupplier)
    : supplierId && detail && detail.supplier_id === supplierId
      ? (detail.supplier_name ?? "")
      : supplierId && suppliersQuery.isPending
        ? t("common.loading-2", "Loading…")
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
      auditEntries.push({ label: t("common.closed", "Closed"), when: detail.closed_at, actor: detail.closed_by });
    }
    if (detail.cancelled_at) {
      auditEntries.push({
        label: t("common.cancelled", "Cancelled"),
        when: detail.cancelled_at,
        actor: detail.cancelled_by,
      });
    }
    if (detail.confirmed_at) {
      auditEntries.push({
        label: t("purchasing.confirmed", "Confirmed"),
        when: detail.confirmed_at,
        actor: detail.confirmed_by,
      });
    }
    auditEntries.push({ label: t("common.created", "Created"), when: detail.created_at, actor: detail.created_by });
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
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.purchase-orders", "Purchase orders"), to: "/purchasing/purchase-orders" },
          { label: detail?.document_number ?? t("purchasing.new-po", "New PO") },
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
              {t("common.back", "Back")}
            </Link>
            {!isNew && detail && canCreate ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCopy()}
              >
                {busyAction === "COPY" ? t("purchasing.action-copying", "Copying…") : t("common.action-copy", "Copy")}
              </Button>
            ) : null}
            {canPrint && detail ? (
              <>
                <label className="sr-only" htmlFor="po-document-template">
                  {t("purchasing.document-template", "Document template")}
                </label>
                <Select
                  id="po-document-template"
                  aria-label={t("purchasing.document-template", "Document template")}
                  value={documentTemplateId}
                  disabled={documentTemplatesQuery.isPending}
                  onChange={(event) => {
                    documentTemplateTouchedRef.current = true;
                    setDocumentTemplateId(event.target.value);
                  }}
                >
                  {documentTemplates.length === 0 ? (
                    <option value="">{t("purchasing.no-active-template", "No active template")}</option>
                  ) : null}
                  {documentTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                      {template.supplier_id
                        ? template.is_default
                          ? ` ${t("purchasing.supplier-default", "(supplier default)")}`
                          : ` ${t("purchasing.supplier", "(supplier)")}`
                        : template.is_default
                          ? ` ${t("purchasing.standard-default", "(standard default)")}`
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
                  {t("common.action-print", "Print")}
                </Button>
                <Button
                  type="button"
                  disabled={pdfBusy}
                  onClick={() => void handleDownloadPdf()}
                >
                  {pdfBusy ? t("purchasing.action-pdf", "PDF…") : t("purchasing.action-pdf-2", "PDF")}
                </Button>
              </>
            ) : null}
            {showReceiveAction && detail ? (
              <Link
                className="btn btn-primary"
                to="/purchasing/goods-receipts/new"
                search={{ purchaseOrderId: detail.id }}
              >
                {t("purchasing.receive-goods", "Receive goods")}
              </Link>
            ) : null}
            {showInvoiceAction && detail ? (
              <Link
                className="btn"
                to="/purchasing/purchase-invoices/new"
                search={{ purchaseOrderId: detail.id }}
              >
                {t("purchasing.record-invoice", "Record invoice")}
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
                {t("purchasing.close-short", "Close short")}
              </Button>
            ) : null}
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={handleSave}
              >
                {busyAction === "SAVE" ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : null}
            {showConfirmAsAction ? (
              <Button
                type="button"
                variant="primary"
                disabled={!confirmEnabled || busyAction !== null}
                onClick={() => void handleConfirm()}
              >
                {busyAction === "CONFIRM" ? t("purchasing.action-confirming", "Confirming…") : t("common.action-confirm", "Confirm")}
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
                {t("common.action-cancel", "Cancel")}
              </Button>
            ) : null}
          </>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
          {hintVisible ? (
            <p>{t(
              "purchasing.switch-to-planned-to-save-incomplete-work",
              "Switch to Planned to save incomplete work.",
            )}</p>
          ) : null}
        </div>
      ) : null}
      {pdfError ? (
        <div className="error-state" role="alert" data-testid="po-pdf-error">
          {pdfError}
        </div>
      ) : null}

      <WorkflowStrip steps={workflowSteps} label={t("purchasing.purchase-order-workflow", "Purchase order workflow")} />

      <div className="document-layout">
        <div className="stack">
          <section className="form-section" aria-labelledby="po-header-title">
            <div className="form-section-head">
              <span className="ordinal">01</span>
              <h2 id="po-header-title">{t("purchasing.order-header", "Order header")}</h2>
              <span className="panel-meta">
                {detail?.warehouse_code ?? t("common.gbp", "GBP")}
              </span>
            </div>
            <div className="form-grid">
              <LookupField
                id="po-supplier"
                label={t("common.supplier", "Supplier")}
                required={toggleVisible ? intendedStatus >= 20 : status === 30}
                value={supplierDisplay}
                placeholder={t("common.select-supplier", "Select supplier")}
                disabled={!editable}
                hint={t(
                  "purchasing.active-suppliers-only-picked-never-typed",
                  "Active suppliers only · Picked, never typed",
                )}
                onBrowse={() => setSupplierPickerOpen(true)}
                onClear={
                  editable
                    ? () => {
                        setSupplierId("");
                        if (!incotermTouchedRef.current) setIncoterm(NO_INCOTERM);
                        setIsDirty(true);
                      }
                    : undefined
                }
              />
              <Field
                label={t("common.warehouse", "Warehouse")}
                htmlFor="po-warehouse"
                required={toggleVisible ? intendedStatus >= 20 : status === 30}
              >
                <Select
                  id="po-warehouse"
                  aria-label={t("common.warehouse", "Warehouse")}
                  disabled={!editable}
                  value={warehouseId}
                  onChange={(event) => handleWarehouseChange(event.target.value)}
                >
                  <option value="">{t("common.select-warehouse", "Select warehouse")}</option>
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
              <Field label={t("common.order-date", "Order date")} htmlFor="po-order-date" required>
                <Input
                  id="po-order-date"
                  type="date"
                  aria-label={t("common.order-date", "Order date")}
                  disabled={!editable}
                  value={orderDate}
                  onChange={(event) => {
                    setOrderDate(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <Field
                label={t("purchasing.expected", "Expected")}
                htmlFor="po-expected"
                hint={t(
                  "purchasing.applied-to-new-lines-only-leave-it",
                  "Applied to new lines only. Leave it blank to use each line's lead time.",
                )}
              >
                <Input
                  id="po-expected"
                  type="date"
                  aria-label={t("purchasing.expected-date", "Expected date")}
                  disabled={!editable}
                  value={headerExpectedDate}
                  onChange={(event) => {
                    setHeaderExpectedDate(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <Field label={t("purchasing.buyer", "Buyer")} htmlFor="po-buyer">
                <Input
                  id="po-buyer"
                  readOnly
                  disabled
                  value={buyerLabel ?? detail?.created_by ?? ""}
                />
              </Field>
              <Field label={t("common.currency", "Currency")} htmlFor="po-currency">
                <Input id="po-currency" readOnly disabled value={detail?.currency_code ?? "GBP"} />
              </Field>
              <Field label={t("common.payment-terms-2", "Payment terms")} htmlFor="po-terms">
                <Select
                  id="po-terms"
                  aria-label={t("common.payment-terms-2", "Payment terms")}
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
              <Field label={t("common.reference", "Reference")} htmlFor="po-reference">
                <Input
                  id="po-reference"
                  aria-label={t("common.reference", "Reference")}
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={reference}
                  placeholder={t("purchasing.e-g-req-2026-0412", "e.g. REQ-2026-0412")}
                  onChange={(event) => {
                    setReference(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <IncotermFields
                idPrefix="po"
                value={incoterm}
                onChange={(next) => {
                  incotermTouchedRef.current = true;
                  setIncoterm(next);
                  setIsDirty(true);
                }}
                disabled={!editable}
                hint={t("purchasing.starts-from-the-suppliers-own-terms", "Starts from the supplier's own terms")}
              />
              {toggleVisible ? (
                <Field label={t("common.status", "Status")} htmlFor="po-status-toggle">
                  <SegmentedControl
                    label={t("purchasing.purchase-order-status", "Purchase order status")}
                    options={[
                      { value: "10", label: t("purchasing.planned", "Planned") },
                      { value: "20", label: t("purchasing.entered", "Entered") },
                    ]}
                    value={String(intendedStatus)}
                    onChange={(value) => {
                      setIntendedStatus(value === "10" ? 10 : 20);
                      setIsDirty(true);
                    }}
                  />
                </Field>
              ) : null}
              {goodsInInstructions ? (
                <Field
                  label={t("purchasing.goods-in-instructions", "Goods-in instructions")}
                  htmlFor="po-goods-in"
                  hint={t(
                    "purchasing.from-the-warehouse-the-order-keeps-this",
                    "From the warehouse. The order keeps this text once it is saved.",
                  )}
                >
                  <Textarea
                    id="po-goods-in"
                    readOnly
                    disabled
                    rows={3}
                    value={goodsInInstructions}
                  />
                </Field>
              ) : null}
            </div>
          </section>

          <Panel aria-labelledby="po-lines-title">
            <PanelHead
              title={t("purchasing.order-lines", "Order lines")}
              id="po-lines-title"
              meta={t(
                "purchasing.value-lines",
                "{value} lines",
                { value: String(assessment.pickedCount).padStart(2, "0") },
              )}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table order-lines-table po-lines-table">
                <caption className="sr-only">
                  {t(
                    "purchasing.purchase-order-lines-with-sku-description-quantity",
                    "Purchase order lines with SKU, description, quantity, unit cost, discount, line total, expected date and VAT.",
                  )}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className={readOnly ? "col-sku-text" : "col-sku"}>{t("common.sku", "SKU")}</th>
                    <th scope="col" className="col-desc">{t("common.description", "Description")}</th>
                    <th scope="col" className="num col-qty">{t("common.qty", "Qty")}</th>
                    <th scope="col" className="col-uom">{t("common.uom", "UOM")}</th>
                    <th scope="col" className="num col-unit">{t("common.unit-cost", "Unit cost")}</th>
                    <th scope="col" className="num col-disc">{t("common.disc", "Disc %")}</th>
                    <th scope="col" className="num col-total">{t("common.line-total", "Line total")}</th>
                    <th scope="col" className={readOnly ? "col-expected-text" : "col-expected"}>{t("purchasing.expected", "Expected")}</th>
                    <th scope="col" className="col-vat">{t("common.vat", "VAT")}</th>
                    {readOnly ? (
                      <>
                        <th scope="col" className="num col-progress">{t("common.received", "Received")}</th>
                        <th scope="col" className="num col-progress">{t("common.invoiced", "Invoiced")}</th>
                        <th scope="col" className="num col-progress">{t("common.closed", "Closed")}</th>
                        <th scope="col" className="num col-progress">{t("common.open", "Open")}</th>
                      </>
                    ) : null}
                    {showLineCloseAction ? (
                      <th scope="col" className="col-remove">{t("purchasing.close", "Close")}</th>
                    ) : null}
                    {activeDimensions.length > 0 ? (
                      <th scope="col" className="col-dimensions">{t("common.dimensions", "Dimensions")}</th>
                    ) : null}
                    {editable ? (
                      <th scope="col" className="col-remove">{t("common.line", "Line")}</th>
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
                    const dimensionSetCount = countSetDimensions(line.dimensions);
                    const dimensionSummary =
                      dimensionSetCount === 0
                        ? t("purchasing.no-dimensions-set", "No dimensions set")
                        : tn("purchasing.count-dimensions-set", dimensionSetCount, { one: "{count} dimension set", other: "{count} dimensions set" });
                    const supplierLine = supplierLineByProduct.get(line.productId);
                    // An unchanged line keeps what it took when it was saved.
                    const keepsTaken =
                      line.taken?.productId === line.productId &&
                      supplierId === (detail?.supplier_id ?? "");
                    const partNumber = keepsTaken
                      ? (line.taken?.supplierPartNumber ?? null)
                      : supplierLine?.supplier_part_number;
                    const lineTerms = keepsTaken
                      ? line.taken?.incoterm
                      : supplierLine;
                    const termsLabel =
                      lineTerms?.incoterm_code &&
                      incotermLabel(lineTerms) !== incotermLabel(incoterm)
                        ? incotermLabel(lineTerms)
                        : null;
                    const qtyWarning =
                      editable && supplierLine
                        ? quantityWarning(
                            line.quantity,
                            supplierLine.moq,
                            supplierLine.order_multiple,
                          )
                        : null;
                    const dateFromLeadTime = editable ? leadTimeDate(line) : "";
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
                                aria-label={t("purchasing.sku-for-line-index", "SKU for line {index}", { index: index + 1 })}
                                readOnly
                                value={
                                  product
                                    ? product.sku
                                    : line.productSku
                                }
                                placeholder={t("common.select-product", "Select product")}
                                onClick={() => setProductPickerIndex(index)}
                              />
                              <Button
                                type="button"
                                size="sm"
                                aria-label={t(
                                  "common.browse-product-for-line-index",
                                  "Browse product for line {index}",
                                  { index: index + 1 },
                                )}
                                onClick={() => setProductPickerIndex(index)}
                              >
                                {t("common.action-browse", "Browse")}
                              </Button>
                            </div>
                          ) : (
                            <span className="sku">
                              {product?.sku ?? line.productSku ?? "—"}
                            </span>
                          )}
                          {line.productId && supplierId && partNumber !== undefined ? (
                            <span className="cell-sub" data-testid={`po-line-${index}-part-number`}>
                              {partNumber
                                ? t("purchasing.supplier-part-part-number", "Supplier part {partNumber}", { partNumber })
                                : t("purchasing.no-supplier-part-number", "No supplier part number")}
                            </span>
                          ) : null}
                        </td>
                        <td className="desc">
                          {product?.description ?? line.productDescription}
                          {termsLabel ? (
                            <span className="cell-sub" data-testid={`po-line-${index}-incoterm`}>
                              {t("purchasing.delivery-terms-label", "Delivery {termsLabel}", { termsLabel })}
                            </span>
                          ) : null}
                        </td>
                        <td className="num col-qty">
                          {editable ? (
                            <>
                              <Input
                                id={`po-line-${index}-quantity`}
                                aria-label={t("common.quantity-for-line-index", "Quantity for line {index}", { index: index + 1 })}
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
                                <p className="field-error">{t("common.qty-must-be-0", "Qty must be > 0")}</p>
                              ) : null}
                              {qtyWarning ? (
                                <span
                                  className="cell-sub cell-warning"
                                  data-testid={`po-line-${index}-quantity-warning`}
                                >
                                  {qtyWarning}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            formatQuantity(line.quantity)
                          )}
                        </td>
                        <td className="col-uom">{uomLabel || "—"}</td>
                        <td className="num col-unit">
                          {editable ? (
                            <>
                              <Input
                                id={`po-line-${index}-unit-cost`}
                                aria-label={t("purchasing.unit-cost-for-line-index", "Unit cost for line {index}", { index: index + 1 })}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={line.unitCost}
                                autoComplete="off"
                                placeholder="0.00"
                                aria-invalid={costError ? true : undefined}
                                onChange={(event) =>
                                  updateLine(index, typedPrice(event.target.value))
                                }
                                onBlur={() => {
                                  if (line.unitCost.trim() === "") {
                                    void findPrices([line], supplierId);
                                  }
                                }}
                              />
                              <PriceSourceNote
                                line={line}
                                testId={`po-line-${index}-price-source`}
                              />
                            </>
                          ) : (
                            <>
                              {formatMoneyGBP(line.unitCost)}
                              <PriceSourceNote
                                line={line}
                                testId={`po-line-${index}-price-source`}
                              />
                            </>
                          )}
                        </td>
                        <td className="num col-disc">
                          {editable ? (
                            <Input
                              id={`po-line-${index}-discount`}
                              aria-label={t(
                                "purchasing.discount-percent-for-line-index",
                                "Discount percent for line {index}",
                                { index: index + 1 },
                              )}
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
                            <>
                              <Input
                                id={`po-line-${index}-expected`}
                                type="date"
                                aria-label={t(
                                  "purchasing.expected-date-for-line-index",
                                  "Expected date for line {index}",
                                  { index: index + 1 },
                                )}
                                value={line.expectedDate}
                                aria-invalid={expectedError ? true : undefined}
                                onChange={(event) =>
                                  updateLine(index, {
                                    expectedDate: event.target.value,
                                  })
                                }
                              />
                              {dateFromLeadTime ? (
                                <span
                                  className="cell-sub"
                                  data-testid={`po-line-${index}-lead-time-date`}
                                >
                                  {t(
                                    "purchasing.date-from-lead-time-from-the-lead-time",
                                    "{dateFromLeadTime} from the lead time",
                                    { dateFromLeadTime: formatDate(dateFromLeadTime) },
                                  )}
                                </span>
                              ) : null}
                            </>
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
                                aria-label={t("purchasing.close-line-index-short", "Close line {index} short", { index: index + 1 })}
                                onClick={() => {
                                  setCloseError(null);
                                  setCloseTarget({ type: "line", index });
                                }}
                              >
                                {t("common.action-close", "Close")}
                              </Button>
                            ) : (
                              "—"
                            )}
                          </td>
                        ) : null}
                        {activeDimensions.length > 0 ? (
                          <td className="col-dimensions">
                            <div className="dimension-cell">
                              <Button
                                type="button"
                                size="sm"
                                disabled={!editable}
                                data-testid={`po-line-${index}-dimensions-button`}
                                aria-label={t(
                                  "purchasing.dimensions-for-line-index-line",
                                  "Dimensions for line {index}: {line}",
                                  { index: index + 1, line: dimensionSummary },
                                )}
                                onClick={() => setDimensionsLineIndex(index)}
                              >
                                {dimensionSummary}
                              </Button>
                              {activeDimensions.map((dimension) => {
                                const values =
                                  dimensionValuesById.get(dimension.id) ?? [];
                                const selectedId =
                                  line.dimensions[dimension.id] ?? "";
                                const selectedValue = values.find(
                                  (row) => row.id === selectedId,
                                );
                                return selectedValue ? (
                                  <span
                                    key={dimension.id}
                                    className="cell-sub dimension-chip"
                                    data-testid={`po-line-${index}-dimension-chip-${dimension.code}`}
                                  >
                                    {dimension.code}={selectedValue.code}
                                  </span>
                                ) : null;
                              })}
                            </div>
                          </td>
                        ) : null}
                        {editable ? (
                          <td className="col-remove">
                            <span className="row-actions">
                              <Button
                                type="button"
                                size="sm"
                                data-testid={`po-line-${index}-copy`}
                                aria-label={t("common.copy-line-index", "Copy line {index}", { index: index + 1 })}
                                onClick={() => copyLine(index)}
                              >
                                {t("common.action-copy", "Copy")}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                aria-label={t("common.remove-line-index", "Remove line {index}", { index: index + 1 })}
                                onClick={() => requestRemoveLine(index)}
                              >
                                ×
                              </Button>
                            </span>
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
                    {t("common.add-line", "Add line")}
                  </Button>
                ) : null}
                <p className="doc-summary-note">
                  {tx("purchasing.value-lines-all-prices-gbp", "{value} lines · All prices GBP", { value: <strong>
                    {String(assessment.pickedCount).padStart(2, "0")}
                  </strong> })}
                </p>
                {showReceivingProgress && detail ? (
                  <p className="doc-summary-note" data-testid="po-received-pct">
                    {t("purchasing.receiving-progress-received-label-line-received-line2", "Receiving progress: received {label} · {line} received · {line2} closed short", { label: formatReceivedPercent(detail.received_pct).label, line: formatQuantity(
                      sumDecimalStrings(
                        lines.map((line) => line.quantityReceived),
                      ),
                    ), line2: formatQuantity(
                      sumDecimalStrings(lines.map((line) => line.quantityClosed)),
                    ) })}
                  </p>
                ) : null}
                {showInvoicingProgress ? (
                  <p className="doc-summary-note" data-testid="po-invoiced-progress">
                    {t(
                      "purchasing.invoicing-progress-invoiced-invoiced-remaining-to-invoice",
                      "Invoicing progress: invoiced {invoiced} · Remaining to invoice {remaining}",
                      { invoiced: formatQuantity(invoicingTotals.invoiced), remaining: formatQuantity(invoicingTotals.remaining) },
                    )}
                  </p>
                ) : null}
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("common.subtotal", "Subtotal")}</dt>
                    <dd data-testid="po-subtotal">{formatMoneyGBP(shownSubtotal)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.vat", "VAT")}</dt>
                    <dd data-testid="po-vat">
                      {shownVat === null ? "—" : formatMoneyGBP(shownVat)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.charges-net", "Charges net")}</dt>
                    <dd data-testid="po-charges-net">
                      {formatMoneyGBP(shownChargesNet)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("purchasing.vat-on-charges", "VAT on charges")}</dt>
                    <dd data-testid="po-charges-vat">
                      {formatMoneyGBP(shownChargesVat)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("common.total", "Total")}</dt>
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

        <aside className="rail" aria-label={t("purchasing.purchase-order-rail", "Purchase order rail")}>
          {editable ? (
            <Panel aria-labelledby="po-checks-title">
              <PanelHead title={t("purchasing.document-checks", "Document checks")} id="po-checks-title" meta={t("purchasing.live", "Live")} />
              <PanelBody>
                <ul className="checks-list">
                  {[
                    { label: t("common.supplier", "Supplier"), ok: assessment.supplierOk },
                    { label: t("common.lines", "Lines"), ok: assessment.linesOk },
                    { label: t("purchasing.quantities", "Quantities"), ok: assessment.quantitiesOk },
                    { label: t("purchasing.expected-dates", "Expected dates"), ok: assessment.expectedOk },
                  ].map((check) => (
                    <li
                      key={check.label}
                      className={check.ok ? "check-ok" : "check-warn"}
                    >
                      <StatusDot tone={check.ok ? "bright" : "faint"} />
                      <span className="check-label">{check.label}</span>
                      <span className="check-value">
                        {check.ok ? t("purchasing.ok", "OK") : t("common.error", "Error")}
                      </span>
                    </li>
                  ))}
                </ul>
                {!assessment.strictOk &&
                ((toggleVisible && intendedStatus >= 20) || status === 30) ? (
                  <p className="checks-note">{t("purchasing.confirm-blocked-while-errors-exist", "Confirm blocked while errors exist")}</p>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="po-supplier-card-title">
            <PanelHead title={t("common.supplier", "Supplier")} id="po-supplier-card-title" meta={t("purchasing.partner", "Partner")} />
            <PanelBody>
              <p className="rail-name">
                {liveSupplier?.name ?? detail?.supplier_name ?? "—"}
              </p>
              <dl>
                <div className="kv">
                  <dt>{t("purchasing.contact", "Contact")}</dt>
                  <dd>{liveSupplier?.email ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.phone", "Phone")}</dt>
                  <dd>{liveSupplier?.phone ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.terms", "Terms")}</dt>
                  <dd>{termLabel(paymentTermId || detail?.payment_term_id || null)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.location", "Location")}</dt>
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
                  {t("purchasing.view-supplier", "View supplier")}
                </Link>
              ) : null}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="po-related-title">
            <PanelHead title={t("purchasing.related-documents", "Related documents")} id="po-related-title" meta="P2P" />
            <PanelBody>
              {canViewReceipts && relatedReceipts.length > 0 ? (
                relatedReceipts.map((receipt) => (
                  <p key={receipt.id}>
                    <Link
                      className="row-link"
                      to="/purchasing/goods-receipts/$goodsReceiptId"
                      params={{ goodsReceiptId: receipt.id }}
                    >
                      {receipt.document_number} ·{" "}
                      {sentenceCase(grnStatusLabel(receipt.status))}
                    </Link>
                  </p>
                ))
              ) : (
                <p className="cell-sub">{t("common.none", "None")}</p>
              )}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="po-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="po-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              {auditEntries.length === 0 ? (
                <p className="cell-sub">{t("common.none", "None")}</p>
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
                      <dt>{t("common.cancel-reason", "Cancel reason")}</dt>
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
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "purchasing.active-suppliers-that-purchase-orders-can-be",
          "Active suppliers that purchase orders can be raised against.",
        )}
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={supplierPickerColumns(termLabel)}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded.")
            : undefined
        }
        addedKeys={supplierId ? [supplierId] : []}
        emptyMessage={t("purchasing.no-active-suppliers", "No active suppliers")}
        onSelect={(row) => handleSupplierSelect(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />

      <EntityPicker
        open={productPickerIndex !== null}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("purchasing.active-products-that-can-be-ordered", "Active products that can be ordered.")}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: t("common.sku", "SKU"),
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: t("common.product", "Product"),
            render: (row: ProductRecord) => row.description,
          },
          {
            key: "status",
            header: t("common.status", "Status"),
            render: (row: ProductRecord) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.")
            : undefined
        }
        addedKeys={
          productPickerIndex !== null && lines[productPickerIndex]?.productId
            ? [lines[productPickerIndex].productId]
            : []
        }
        emptyMessage={t("common.no-active-products", "No active products")}
        onSelect={(row) => handleProductSelect(row)}
        onClose={() => setProductPickerIndex(null)}
      />

      <ConfirmDialog
        open={removeIndex !== null}
        title={t("common.remove-line", "Remove line")}
        description={
          removeIndex !== null
            ? t(
              "purchasing.line-remove-index-product-sku-will-be-removed-this",
              "Line {removeIndex}{productSku} will be removed. This cannot be undone before saving.",
              { removeIndex: removeIndex + 1, productSku: lines[removeIndex]?.productSku ? ` · ${lines[removeIndex].productSku}` : "" },
            )
            : undefined
        }
        confirmLabel={t("common.action-remove", "Remove")}
        onConfirm={() => {
          if (removeIndex !== null) {
            actuallyRemoveLine(removeIndex);
          }
        }}
        onClose={() => setRemoveIndex(null)}
      />

      <DimensionLineModal
        open={dimensionsLineIndex !== null}
        idPrefix={`po-line-${dimensionsLineIndex ?? 0}`}
        lineNumber={(dimensionsLineIndex ?? 0) + 1}
        eyebrow={t(
          "purchasing.line-dimensions-line-index",
          "Line {dimensionsLineIndex}",
          { dimensionsLineIndex: (dimensionsLineIndex ?? 0) + 1 },
        )}
        subtitle={
          modalDimensionLine
            ? [modalDimensionLine.productSku, modalDimensionLine.productDescription]
                .filter(Boolean)
                .join(" · ") || null
            : null
        }
        dimensions={activeDimensions}
        valuesById={dimensionValuesById}
        value={modalDimensionLine?.dimensions ?? {}}
        disabled={!editable}
        onClose={() => setDimensionsLineIndex(null)}
        onConfirm={(next) => {
          if (
            dimensionsLineIndex !== null &&
            modalDimensionLine &&
            dimensionValuesDiffer(modalDimensionLine.dimensions, next)
          ) {
            updateLine(dimensionsLineIndex, {
              dimensions: { ...next },
            });
          }
          setDimensionsLineIndex(null);
        }}
        confirmTestId="po-line-dimensions-confirm"
      />

      {detail ? (
        <ReasonDialog
          open={closeTarget !== null}
          title={t("purchasing.close-short", "Close short")}
          subject={
            closeTarget?.type === "line"
              ? `${detail.document_number} · ${t("purchasing.line-number", "Line {number}", { number: closeTarget.index + 1 })}${lines[closeTarget.index]?.productSku ? ` · ${lines[closeTarget.index].productSku}` : ""}`
              : `${detail.document_number} · ${statusLabel(detail.status)}`
          }
          note={t(
            "purchasing.the-open-quantity-is-closed-short-and",
            "The open quantity is closed short and cannot be received again. The order may move to closed.",
          )}
          confirmLabel={t("purchasing.close-short", "Close short")}
          busyLabel={t("purchasing.action-closing", "Closing…")}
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
          title={t("purchasing.cancel-purchase-order", "Cancel purchase order")}
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note={t(
            "purchasing.the-order-becomes-cancelled-and-cannot-be",
            "The order becomes cancelled and cannot be edited. Confirmed on-order quantities are released.",
          )}
          confirmLabel={t("purchasing.cancel-order", "Cancel order")}
          busyLabel={t("common.action-cancelling", "Cancelling…")}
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
