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
import {
  downloadPdfBlob,
  generateSalesOrderAcknowledgementPdf,
} from "@/features/documents/api";
import { AllocationSection } from "@/features/fulfilment/allocation-section";
import { SharedChargesPanel } from "@/features/charges/charges-panel";
import { trimDecimalZeros } from "@/features/charges/constants";
import type { DocumentChargeSnapshot } from "@/features/charges/api";
import {
  formatQuantity,
  formatTimestamp,
} from "@/features/inventory/format";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import { salesInvoicesQueryOptions } from "@/features/sales-invoicing/queries";
import { apiErrorMessage as ledgerErrorMessage } from "@/features/ledger/errors";
import {
  resolveDimension as resolveDimensionValue,
  type DimensionOwnerType,
} from "@/features/ledger/api";
import {
  accountingSettingsQueryOptions,
  dimensionDefaultsQueryOptions,
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
  vatCodesQueryOptions,
} from "@/features/ledger/queries";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import type { ProductRecord } from "@/lib/api/catalog";
import type { ApiResult } from "@/lib/api/client";
import {
  productsQueryOptions,
  uomsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  customerQueryOptions,
  customersQueryOptions,
  paymentTermsQueryOptions,
} from "@/features/partners/queries";
import {
  previewPricing,
  pricingSourceLabel,
} from "@/features/pricing/api";
import { priceListsQueryOptions } from "@/features/pricing/queries";
import type {
  SalesOrderAcknowledgeOut,
  SalesOrderChargeRequest,
  SalesOrderLineOut,
  SalesOrderOut,
} from "./api";
import {
  CANCELLABLE_STATUSES,
  CLOSABLE_STATUSES,
  EDITABLE_STATUSES,
  NON_STOCK_PRODUCT_TYPE_CODES,
  WORKFLOW_STEPS,
  lineFulfilmentLabel,
  statusLabel,
  statusTone,
} from "./constants";
import { CreditPanel, type CreditBlockedInfo } from "./credit-panel";
import { apiErrorMessage, detailString, isUnauthenticated } from "./errors";
import { customerLabel, salesCustomerPickerColumns } from "./picker-columns";
import {
  assessSalesOrder,
  isPositiveQuantity,
  isValidDiscountPercent,
  isValidUnitPrice,
} from "./schemas";
import {
  lineNetAmount,
  multiplyDecimalStrings,
  vatAmount,
} from "@/features/purchasing/schemas";
import {
  acknowledgeSalesOrderAndInvalidate,
  cancelSalesOrderAndInvalidate,
  closeShortSalesOrderAndInvalidate,
  copySalesOrderAndInvalidate,
  createSalesOrderAndInvalidate,
  enterSalesOrderAndInvalidate,
  planSalesOrderAndInvalidate,
  salesOrderQueryOptions,
  setCustomerCreditHoldAndInvalidate,
  updateSalesOrderAndInvalidate,
} from "./queries";

export interface SalesOrderFormPageProps {
  salesOrderId?: string;
  /** `sales:order:create` — shows [ COPY ] on an existing order. */
  canCreate?: boolean;
  canEdit: boolean;
  canAcknowledge: boolean;
  canCancel: boolean;
  canClose: boolean;
  canOverrideCredit: boolean;
  canOverrideCharges: boolean;
  canOverrideDimension: boolean;
  canHoldCustomer: boolean;
  /** Feature 16 fulfilment permissions; the section hides without them. */
  canViewAllocations?: boolean;
  canAllocate?: boolean;
  canReleaseAllocation?: boolean;
  canCreateShipment?: boolean;
  canViewShipments?: boolean;
  /** Feature 17 invoicing progress + non-stock invoicing entry. */
  canCreateInvoice?: boolean;
  canViewInvoices?: boolean;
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
  unitPrice: string;
  discountPercent: string;
  vatCodeId: string | null;
  vatRatePct: string | null;
  fulfilmentStatus: string;
  quantityAllocated: string;
  quantityFulfilled: string;
  quantityInvoiced: string;
  quantityClosed: string;
  dimensions: Record<string, string>;
  dimensionsInitial: Record<string, string>;
  dimensionReason: string;
  priceSource: string | null;
  isPriceOverride: boolean;
}

let draftLineCounter = 0;

function blankLine(): DraftLine {
  draftLineCounter += 1;
  return {
    key: `so-line-${draftLineCounter}`,
    id: null,
    productId: "",
    productSku: "",
    productDescription: "",
    productTypeCode: "",
    uomCode: "",
    quantity: "",
    unitPrice: "",
    discountPercent: "",
    vatCodeId: null,
    vatRatePct: null,
    fulfilmentStatus: "unfulfilled",
    quantityAllocated: "0",
    quantityFulfilled: "0",
    quantityInvoiced: "0",
    quantityClosed: "0",
    dimensions: {},
    dimensionsInitial: {},
    dimensionReason: "",
    priceSource: null,
    isPriceOverride: false,
  };
}

function dimensionsFromLine(
  dimensions: SalesOrderLineOut["dimensions"],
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

function dimensionDeviated(line: DraftLine): boolean {
  const keys = new Set([
    ...Object.keys(line.dimensions),
    ...Object.keys(line.dimensionsInitial),
  ]);
  for (const key of keys) {
    if ((line.dimensions[key] ?? "") !== (line.dimensionsInitial[key] ?? "")) {
      return true;
    }
  }
  return false;
}

function draftLineFromServer(line: SalesOrderLineOut): DraftLine {
  draftLineCounter += 1;
  const dimensions = dimensionsFromLine(line.dimensions);
  return {
    key: `so-line-${draftLineCounter}`,
    id: line.id,
    productId: line.product_id,
    productSku: line.product_sku,
    productDescription: line.product_description,
    productTypeCode: line.product_type_code,
    uomCode: line.uom_code,
    quantity: line.quantity,
    unitPrice: line.is_price_override ? line.unit_price : "",
    discountPercent: line.discount_percent,
    vatCodeId: line.vat_code_id,
    vatRatePct: line.vat_rate_pct,
    fulfilmentStatus: line.fulfilment_status,
    quantityAllocated: line.quantity_allocated,
    quantityFulfilled: line.quantity_fulfilled,
    quantityInvoiced: line.quantity_invoiced,
    quantityClosed: line.quantity_closed,
    dimensions,
    dimensionsInitial: dimensions,
    dimensionReason: "",
    priceSource: line.price_source,
    isPriceOverride: line.is_price_override,
  };
}

function chargesFromDetail(detail: SalesOrderOut): DocumentChargeSnapshot[] {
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
  customerId: string;
  warehouseId: string;
  orderDate: string;
  requiredDate: string;
  paymentTermId: string;
  priceListId: string;
  reference: string;
  delivery: DeliveryDraft;
  lines: DraftLine[];
  charges: DocumentChargeSnapshot[];
}

interface DeliveryDraft {
  line1: string;
  line2: string;
  city: string;
  county: string;
  postcode: string;
  country: string;
}

const EMPTY_DELIVERY: DeliveryDraft = {
  line1: "",
  line2: "",
  city: "",
  county: "",
  postcode: "",
  country: "",
};

function draftFromDetail(detail: SalesOrderOut): DetailDraft {
  return {
    customerId: detail.customer_id ?? "",
    warehouseId: detail.warehouse_id ?? "",
    orderDate: detail.order_date,
    requiredDate: detail.required_date ?? "",
    paymentTermId: detail.payment_term_id ?? "",
    priceListId: detail.price_list_id ?? "",
    reference: detail.reference ?? "",
    delivery: {
      line1: detail.delivery_address_line1 ?? "",
      line2: detail.delivery_address_line2 ?? "",
      city: detail.delivery_city ?? "",
      county: detail.delivery_county ?? "",
      postcode: detail.delivery_postcode ?? "",
      country: detail.delivery_country_code ?? "",
    },
    lines: detail.lines.map(draftLineFromServer),
    charges: chargesFromDetail(detail),
  };
}

function isStructurallyValidLine(line: DraftLine): boolean {
  return (
    isPositiveQuantity(line.quantity) &&
    isValidUnitPrice(line.unitPrice) &&
    (line.discountPercent.trim() === "" ||
      isValidDiscountPercent(line.discountPercent))
  );
}

function addDaysToISODate(dateISO: string, days: number): string {
  const date = new Date(`${dateISO}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * One form screen for new, Planned (10) and Entered (20) orders, with
 * the acknowledged (30) order rendered read-only in the same layout.
 * The credit panel collects an optional override reason, submits the
 * acknowledgment, then presents the server's exposure/limit/warning
 * outcome and allocation counts exactly as returned (feature 16 has
 * not landed, so the stub counts are labelled honestly). No PDF
 * button: the backend generates no acknowledgement PDF yet.
 */
export function SalesOrderFormPage({
  salesOrderId,
  canCreate = false,
  canEdit,
  canAcknowledge,
  canCancel,
  canClose,
  canOverrideCredit,
  canOverrideCharges,
  canOverrideDimension,
  canHoldCustomer,
  canViewAllocations = false,
  canAllocate = false,
  canReleaseAllocation = false,
  canCreateShipment = false,
  canViewShipments = false,
  canCreateInvoice = false,
  canViewInvoices = false,
}: SalesOrderFormPageProps) {
  const isNew = salesOrderId === undefined;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const detailQuery = useQuery({
    ...salesOrderQueryOptions(salesOrderId ?? ""),
    enabled: !isNew,
  });

  const [detail, setDetail] = useState<SalesOrderOut | null>(null);
  // Feature 17: invoices linked to this order (display only).
  const linkedInvoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      salesOrderId: detail?.id,
      pageSize: 100,
    }),
    enabled: Boolean(detail?.id && canViewInvoices),
    retry: false,
  });
  const [etag, setEtag] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [orderDate, setOrderDate] = useState(() => todayISODate());
  const [requiredDate, setRequiredDate] = useState("");
  const [paymentTermId, setPaymentTermId] = useState("");
  const [priceListId, setPriceListId] = useState("");
  const [reference, setReference] = useState("");
  const [delivery, setDelivery] = useState<DeliveryDraft>(EMPTY_DELIVERY);
  const [intendedStatus, setIntendedStatus] = useState<10 | 20>(20);
  const [lines, setLines] = useState<DraftLine[]>(() => [blankLine()]);
  const [charges, setCharges] = useState<DocumentChargeSnapshot[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [priceListPickerOpen, setPriceListPickerOpen] = useState(false);
  const [productPickerIndex, setProductPickerIndex] = useState<number | null>(null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdBusy, setHoldBusy] = useState(false);
  const [holdError, setHoldError] = useState<string | null>(null);
  const [ackOpen, setAckOpen] = useState(false);
  const [ackBusy, setAckBusy] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [ackBlocked, setAckBlocked] = useState<CreditBlockedInfo | null>(null);
  const [ackResult, setAckResult] = useState<SalesOrderAcknowledgeOut | null>(null);
  const [ackOutcome, setAckOutcome] = useState<SalesOrderAcknowledgeOut | null>(null);

  const initializedRef = useRef<string | null>(null);
  const termsTouchedRef = useRef(false);
  const requiredTouchedRef = useRef(false);

  const applyResult = useCallback(
    (
      result: ApiResult<SalesOrderOut>,
      opts: { resetDraft?: boolean } = {},
    ) => {
      const data = result.data;
      const resetDraft = opts.resetDraft ?? true;
      setDetail(data);
      setEtag(result.etag ?? `"${data.version}"`);
      if (!resetDraft) {
        return;
      }
      const draft = draftFromDetail(data);
      setCustomerId(draft.customerId);
      setWarehouseId(draft.warehouseId);
      setOrderDate(draft.orderDate);
      setRequiredDate(draft.requiredDate);
      setPaymentTermId(draft.paymentTermId);
      setPriceListId(draft.priceListId);
      setReference(draft.reference);
      setDelivery(draft.delivery);
      setLines(
        EDITABLE_STATUSES.includes(data.status) && draft.lines.length === 0
          ? [blankLine()]
          : draft.lines,
      );
      setCharges(draft.charges);
      setIsDirty(false);
    },
    [],
  );

  useEffect(() => {
    if (isNew || !detailQuery.data || initializedRef.current === salesOrderId) {
      return;
    }
    initializedRef.current = salesOrderId ?? null;
    applyResult(detailQuery.data);
  }, [applyResult, detailQuery.data, isNew, salesOrderId]);

  // Reference data ------------------------------------------------------------
  const customersQuery = useQuery(
    customersQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const customers = useMemo(
    () => customersQuery.data?.data ?? [],
    [customersQuery.data?.data],
  );
  const customerById = useMemo(
    () => new Map(customers.map((row) => [row.id, row])),
    [customers],
  );
  const liveCustomerQuery = useQuery(customerQueryOptions(customerId));
  const liveCustomer = liveCustomerQuery.data?.data ?? null;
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
  const priceListsQuery = useQuery(priceListsQueryOptions({ pageSize: 100 }));
  const priceLists = useMemo(
    () => priceListsQuery.data?.data ?? [],
    [priceListsQuery.data?.data],
  );
  const priceListById = useMemo(
    () => new Map(priceLists.map((row) => [row.id, row])),
    [priceLists],
  );
  const vatCodesQuery = useQuery(vatCodesQueryOptions());
  const vatCodeById = useMemo(
    () => new Map((vatCodesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [vatCodesQuery.data?.data],
  );
  const settingsQuery = useQuery(accountingSettingsQueryOptions());
  const salesLeadtimeDays = settingsQuery.data?.sales_leadtime_days;
  const leadtimeHint = settingsQuery.isSuccess
    ? `DEFAULTS TO TODAY + ${salesLeadtimeDays ?? 5} DAYS (SALES LEAD TIME)`
    : undefined;

  useEffect(() => {
    if (!isNew || requiredTouchedRef.current || !settingsQuery.isSuccess) {
      return;
    }
    setRequiredDate(
      addDaysToISODate(todayISODate(), salesLeadtimeDays ?? 5),
    );
  }, [isNew, salesLeadtimeDays, settingsQuery.isSuccess]);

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

  // Pricing previews (resolved price display from feature 14) -----------------
  const pickedLines = useMemo(
    () => lines.filter((line) => line.productId),
    [lines],
  );
  const previewQueries = useQueries({
    queries: pickedLines.map((line) => ({
      queryKey: [
        "sales",
        "pricing-preview",
        line.productId,
        customerId,
        priceListId,
        line.quantity,
        orderDate,
        line.unitPrice.trim(),
        line.discountPercent.trim(),
      ],
      queryFn: () =>
        previewPricing({
          product_id: line.productId,
          customer_id: customerId || null,
          quantity: line.quantity.trim() || "0",
          header_price_list_id: priceListId || null,
          document_date: orderDate || todayISODate(),
          line_override_price: line.unitPrice.trim() || null,
          line_override_discount_pct: line.discountPercent.trim() || null,
        }),
      enabled:
        Boolean(line.productId) && isPositiveQuantity(line.quantity),
    })),
  });
  const previewByProductLine = useMemo(() => {
    const map = new Map<string, (typeof previewQueries)[number]>();
    pickedLines.forEach((line, index) => {
      map.set(line.key, previewQueries[index]);
    });
    return map;
  }, [pickedLines, previewQueries]);

  const resolveVatForLine = useCallback(
    (line: DraftLine): { code: string; rate: string } | null => {
      const product = line.productId ? productById.get(line.productId) : undefined;
      const customer = (customerId ? customerById.get(customerId) : undefined) ?? liveCustomer ?? undefined;
      const vatCodeId =
        line.vatCodeId ?? product?.vat_code_id ?? customer?.vat_code_id ?? null;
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
    [customerById, customerId, liveCustomer, orderDate, productById, vatCodeById],
  );

  const effectiveUnitPrice = useCallback(
    (line: DraftLine): string => {
      const typed = line.unitPrice.trim();
      if (typed) {
        return typed;
      }
      const preview = previewByProductLine.get(line.key)?.data;
      return preview?.unit_price ?? "";
    },
    [previewByProductLine],
  );

  const liveTotals = useMemo(() => {
    const subtotal = sumDecimalStrings(
      pickedLines.map((line) =>
        lineNetAmount(
          line.quantity,
          effectiveUnitPrice(line),
          line.discountPercent.trim() || "0",
        ),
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
          lineNetAmount(
            line.quantity,
            effectiveUnitPrice(line),
            line.discountPercent.trim() || "0",
          ),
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
  }, [charges, effectiveUnitPrice, pickedLines, resolveVatForLine]);

  const assessment = useMemo(
    () =>
      assessSalesOrder({
        customerId,
        warehouseId,
        requiredDate,
        lines: lines.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountPercent: line.discountPercent,
          dimensionDeviated: dimensionDeviated(line),
          dimensionReason: line.dimensionReason,
        })),
      }),
    [customerId, warehouseId, requiredDate, lines],
  );

  // Derived state -------------------------------------------------------------
  const status = detail?.status ?? null;
  const readOnly = !isNew && status !== null && !EDITABLE_STATUSES.includes(status);
  const editable = !readOnly && canEdit;
  const showEnter =
    !isNew && status === 10 && canEdit;
  const showPlan = !isNew && status === 20 && editable;
  const showAcknowledge =
    !isNew && status === 20 && canAcknowledge && !readOnly;
  // Acknowledged at some point and not cancelled; the server enforces it too.
  const showAcknowledgementPdf = Boolean(
    detail?.acknowledged_at && status !== 99,
  );
  const showCancelAction =
    !isNew &&
    status !== null &&
    CANCELLABLE_STATUSES.includes(status) &&
    canCancel;
  const showCloseAction =
    !isNew &&
    status !== null &&
    CLOSABLE_STATUSES.includes(status) &&
    canClose &&
    !isDirty;
  const customerOnHold = Boolean(liveCustomer?.credit_hold);
  const customerWarnOnly = Boolean(liveCustomer?.credit_warn_only);
  const creditLimitForPanel = liveCustomer?.credit_limit ?? null;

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
        meta = detail.acknowledged_at
          ? `${formatTimestamp(detail.acknowledged_at)} · ${detail.acknowledged_by ?? ""}`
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
    saveAttempted && formError !== null && status === 20;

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
      const deviated = dimensionDeviated(line);
      return {
        ...(line.id ? { id: line.id } : {}),
        product_id: line.productId,
        quantity: line.quantity.trim() || "0",
        ...(line.unitPrice.trim() ? { unit_price: line.unitPrice.trim() } : {}),
        ...(line.discountPercent.trim()
          ? { discount_percent: line.discountPercent.trim() }
          : {}),
        ...(Object.keys(dimensions).length > 0 ? { dimensions } : {}),
        ...(deviated && line.dimensionReason.trim()
          ? { dimension_override_reason: line.dimensionReason.trim() }
          : {}),
      };
    });
  };

  const buildChargePayloads = (): SalesOrderChargeRequest[] =>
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
    customer_id: customerId || null,
    warehouse_id: warehouseId || null,
    order_date: orderDate || null,
    required_date: requiredDate.trim() || null,
    payment_term_id: paymentTermId || null,
    price_list_id: priceListId || null,
    reference: reference.trim() || null,
    delivery_address_line1: delivery.line1.trim() || null,
    delivery_address_line2: delivery.line2.trim() || null,
    delivery_city: delivery.city.trim() || null,
    delivery_county: delivery.county.trim() || null,
    delivery_postcode: delivery.postcode.trim() || null,
    delivery_country_code: delivery.country.trim() || null,
    lines: buildLinePayloads(mode),
    charges: buildChargePayloads(),
  });

  /** Core save orchestration; throws on failure so enter/ack can chain. */
  const saveSalesOrder = async (): Promise<SalesOrderOut> => {
    if (isNew) {
      const mode = intendedStatus === 10 ? "planned" : "strict";
      const result = await createSalesOrderAndInvalidate(queryClient, {
        initial_status: intendedStatus,
        ...headerPayload(mode),
      });
      applyResult(result);
      return result.data;
    }
    if (!detail) {
      throw new Error("THE SALES ORDER IS NOT LOADED.");
    }
    const mode = detail.status === 10 ? "planned" : "strict";
    const patched = await updateSalesOrderAndInvalidate(
      queryClient,
      detail.id,
      headerPayload(mode),
      currentEtag(),
    );
    applyResult(patched);
    return patched.data;
  };

  const surfaceError = (
    error: unknown,
    fallback: string,
  ) => {
    setFormError(
      error instanceof Error && !("status" in error)
        ? error.message
        : apiErrorMessage(error, fallback),
    );
    setSaveAttempted(true);
  };

  const handleSave = async () => {
    if (busyAction) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("SAVE");
    try {
      const saved = await saveSalesOrder();
      showToast(
        saved.status === 10
          ? "SALES ORDER PLANNED."
          : "SALES ORDER SAVED.",
      );
      if (isNew) {
        void navigate({
          to: "/sales/sales-orders/$salesOrderId",
          params: { salesOrderId: saved.id },
          replace: true,
        });
      }
    } catch (error) {
      surfaceError(error, "THE SALES ORDER COULD NOT BE SAVED.");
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
      const copied = await copySalesOrderAndInvalidate(queryClient, detail.id);
      showToast(
        `ORDER COPIED. NEW DRAFT ${copied.data.document_number} OPENED.`,
      );
      void navigate({
        to: "/sales/sales-orders/$salesOrderId",
        params: { salesOrderId: copied.data.id },
      });
    } catch (error) {
      surfaceError(error, "THE SALES ORDER COULD NOT BE COPIED.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAcknowledgementPdf = async () => {
    if (!detail || busyAction) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("ACK_PDF");
    try {
      const blob = await generateSalesOrderAcknowledgementPdf(detail.id);
      downloadPdfBlob(blob, `${detail.document_number}.pdf`);
      showToast("ACKNOWLEDGEMENT PDF SAVED TO ATTACHMENTS.");
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    } catch (error) {
      surfaceError(error, "THE ACKNOWLEDGEMENT PDF COULD NOT BE GENERATED.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnter = async () => {
    if (!detail || busyAction) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("ENTER");
    try {
      if (isDirty) {
        const patched = await updateSalesOrderAndInvalidate(
          queryClient,
          detail.id,
          headerPayload("planned"),
          currentEtag(),
        );
        applyResult(patched);
      }
      const entered = await enterSalesOrderAndInvalidate(queryClient, detail.id);
      applyResult(entered);
      showToast("SALES ORDER ENTERED.");
    } catch (error) {
      surfaceError(error, "THE SALES ORDER COULD NOT BE ENTERED.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePlan = async () => {
    if (!detail || busyAction || !editable) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("PLAN");
    try {
      if (isDirty) {
        const planned = await planSalesOrderAndInvalidate(queryClient, detail.id);
        applyResult(planned, { resetDraft: false });
        const patchedEtag = planned.etag ?? `"${planned.data.version}"`;
        const patched = await updateSalesOrderAndInvalidate(
          queryClient,
          detail.id,
          headerPayload("planned"),
          patchedEtag,
        );
        applyResult(patched);
      } else {
        const planned = await planSalesOrderAndInvalidate(queryClient, detail.id);
        applyResult(planned);
      }
      showToast("SALES ORDER PLANNED.");
    } catch (error) {
      surfaceError(error, "THE SALES ORDER COULD NOT BE PLANNED.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAcknowledgeClick = async () => {
    if (!detail || busyAction || !showAcknowledge) return;
    setFormError(null);
    setSaveAttempted(false);
    setBusyAction("ACK");
    try {
      if (isDirty) {
        await saveSalesOrder();
      }
      setAckError(null);
      setAckBlocked(null);
      setAckResult(null);
      setAckOpen(true);
    } catch (error) {
      surfaceError(error, "THE SALES ORDER COULD NOT BE SAVED.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAckConfirm = async (overrideReason?: string) => {
    if (!detail || ackBusy) return;
    setAckBusy(true);
    setAckError(null);
    try {
      const acknowledged = await acknowledgeSalesOrderAndInvalidate(
        queryClient,
        detail.id,
        overrideReason,
      );
      setAckResult(acknowledged.data);
      setAckOutcome(acknowledged.data);
      setAckBlocked(null);
      applyResult(acknowledged);
      showToast("SALES ORDER ACKNOWLEDGED.");
    } catch (error) {
      const reason = detailString(error, "reason");
      if (reason === "credit_limit_exceeded") {
        setAckBlocked({
          exposure: detailString(error, "credit_exposure") ?? "0",
          limit: detailString(error, "credit_limit") ?? "0",
        });
      }
      setAckError(
        apiErrorMessage(error, "THE SALES ORDER COULD NOT BE ACKNOWLEDGED."),
      );
    } finally {
      setAckBusy(false);
    }
  };

  const handleCancelConfirm = async (reason: string) => {
    if (!detail) return;
    setCancelBusy(true);
    setCancelError(null);
    try {
      const cancelled = await cancelSalesOrderAndInvalidate(
        queryClient,
        detail.id,
        reason,
      );
      applyResult(cancelled);
      setCancelOpen(false);
      showToast("SALES ORDER CANCELLED.");
    } catch (error) {
      setCancelError(
        ledgerErrorMessage(error, "THE SALES ORDER COULD NOT BE CANCELLED."),
      );
    } finally {
      setCancelBusy(false);
    }
  };

  const handleCloseConfirm = async (reason: string) => {
    if (!detail) return;
    setCloseBusy(true);
    setCloseError(null);
    try {
      const closed = await closeShortSalesOrderAndInvalidate(
        queryClient,
        detail.id,
        reason,
      );
      applyResult(closed);
      setCloseOpen(false);
      showToast("SALES ORDER CLOSED SHORT.");
    } catch (error) {
      setCloseError(
        ledgerErrorMessage(error, "THE SALES ORDER COULD NOT BE CLOSED SHORT."),
      );
    } finally {
      setCloseBusy(false);
    }
  };

  const handleHoldConfirm = async (reason: string) => {
    if (!customerId) return;
    setHoldBusy(true);
    setHoldError(null);
    try {
      await setCustomerCreditHoldAndInvalidate(
        queryClient,
        customerId,
        !customerOnHold,
        reason,
      );
      setHoldOpen(false);
      showToast(customerOnHold ? "CUSTOMER UNHELD." : "CUSTOMER ON HOLD.");
    } catch (error) {
      setHoldError(
        ledgerErrorMessage(error, "THE CUSTOMER HOLD COULD NOT BE SAVED."),
      );
    } finally {
      setHoldBusy(false);
    }
  };

  // Line editing --------------------------------------------------------------
  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
  };

  const updateDelivery = (patch: Partial<DeliveryDraft>) => {
    setDelivery((current) => ({ ...current, ...patch }));
    setIsDirty(true);
  };

  const prefillDimensions = useCallback(
    async (lineKey: string, product: ProductRecord, forCustomerId: string, forWarehouseId: string) => {
      if (activeDimensions.length === 0) return;
      try {
        const ownerRequests: Array<[DimensionOwnerType, string]> = [
          ["product", product.id],
          ["product_category", product.category_id],
        ];
        if (forCustomerId) ownerRequests.push(["customer", forCustomerId]);
        if (forWarehouseId) ownerRequests.push(["warehouse", forWarehouseId]);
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
          current.map((line) => {
            if (line.key !== lineKey) return line;
            const dimensions = { ...resolved, ...line.dimensions };
            return { ...line, dimensions, dimensionsInitial: dimensions };
          }),
        );
      } catch {
        // Defaults are best-effort here; the server resolves on save.
      }
    },
    [activeDimensions, queryClient],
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
      uomCode:
        (product.sales_uom_id
          ? uomById.get(product.sales_uom_id)?.code
          : undefined) ??
        uomById.get(product.uom_id)?.code ??
        target.uomCode,
      vatCodeId: product.vat_code_id ?? target.vatCodeId,
      vatRatePct: target.id ? target.vatRatePct : null,
      unitPrice: target.id ? target.unitPrice : "",
      priceSource: target.id ? target.priceSource : null,
      isPriceOverride: target.id ? target.isPriceOverride : false,
    };
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
    if (!target.id) {
      void prefillDimensions(target.key, product, customerId, warehouseId);
    }
  };

  const handleCustomerSelect = (customerIdToUse: string) => {
    const customer = customerById.get(customerIdToUse);
    setCustomerId(customerIdToUse);
    setIsDirty(true);
    if (customer && !termsTouchedRef.current) {
      setPaymentTermId(customer.payment_term_id ?? "");
    }
    if (customer) {
      setDelivery({
        line1: customer.address_line1 ?? "",
        line2: customer.address_line2 ?? "",
        city: customer.city ?? "",
        county: customer.county ?? "",
        postcode: customer.postcode ?? "",
        country: customer.country_code ?? "",
      });
    }
    for (const line of lines) {
      if (line.productId && !line.id) {
        const product = productById.get(line.productId);
        if (product) {
          void prefillDimensions(line.key, product, customerIdToUse, warehouseId);
        }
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
          void prefillDimensions(line.key, product, customerId, nextWarehouseId);
        }
      }
    }
  };

  const addLine = () => {
    const lastIndex = lines.length - 1;
    const last = lines[lastIndex];
    if (last && !last.productId) {
      setProductPickerIndex(lastIndex);
      return;
    }
    setLines((current) => [...current, blankLine()]);
    setProductPickerIndex(lastIndex + 1);
  };

  const actuallyRemoveLine = (index: number) => {
    setLines((current) => {
      const next = current.filter((_, i) => i !== index);
      return next.length === 0 ? [blankLine()] : next;
    });
    setIsDirty(true);
    setRemoveIndex(null);
  };

  const requestRemoveLine = (index: number) => {
    const line = lines[index];
    if (line && (line.productId || line.quantity.trim() || line.unitPrice.trim())) {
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
          title="SALES ORDER"
          subtitle="LOADING SALES ORDER"
          breadcrumbs={[
            { label: "SALES" },
            { label: "SALES ORDERS", to: "/sales/sales-orders" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING SALES ORDER</strong>
          READING THE ORDER.
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title="SALES ORDER"
          subtitle="THE SALES ORDER COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "SALES ORDERS", to: "/sales/sales-orders" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="so-load-error-title">
          <PanelHead title="SALES ORDER" id="so-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE SALES ORDER COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-orders">
                [ BACK TO SALES ORDERS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? "NEW SALES ORDER";
  const subtitleParts = [
    "SALES ORDER",
    detail ? statusLabel(detail.status) : intendedStatus === 10 ? "PLANNED" : "ENTERED",
    detail?.warehouse_code ?? warehouses.find((row) => row.id === warehouseId)?.code,
    detail?.currency_code ?? "GBP",
  ].filter(Boolean);
  const liveCustomerForDisplay =
    (customerId ? customerById.get(customerId) : undefined) ?? liveCustomer ?? undefined;
  const customerDisplay = liveCustomerForDisplay
    ? customerLabel(liveCustomerForDisplay)
    : customerId && detail && detail.customer_id === customerId
      ? ((detail.customer_code ?? "") +
        (detail.customer_name ? ` · ${detail.customer_name}` : ""))
      : customerId && customersQuery.isPending
        ? "LOADING ..."
        : "";
  const priceListDisplay = priceListId
    ? (priceListById.get(priceListId)?.name ?? "")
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
    if (detail.acknowledged_at) {
      auditEntries.push({
        label: "ACKNOWLEDGED",
        when: detail.acknowledged_at,
        actor: detail.acknowledged_by,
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
    const conversion =
      product?.sales_uom_id && product.sales_uom_conversion
        ? product.sales_uom_conversion
        : "1";
    const stockQty = isStock
      ? multiplyDecimalStrings(line.quantity.trim() || "0", conversion)
      : "0";
    return {
      productId: line.productId,
      quantityStock: stockQty,
      ...(isStock !== undefined ? { isStock } : {}),
    };
  });

  const ackEnabled = assessment.strictOk && busyAction === null;

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle={subtitleParts.join(" · ")}
        breadcrumbs={[
          { label: "SALES" },
          { label: "SALES ORDERS", to: "/sales/sales-orders" },
          { label: detail?.document_number ?? "NEW SO" },
        ]}
        unsaved={editable && isDirty}
        actions={
          <>
            {detail ? (
              <span className="doc-status-line">
                <StatusPill tone={statusTone(detail.status)} done={detail.status === 70}>
                  {statusLabel(detail.status)}
                </StatusPill>
              </span>
            ) : null}
            <Link className="btn" to="/sales/sales-orders">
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
            {showAcknowledgementPdf ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleAcknowledgementPdf()}
              >
                {busyAction === "ACK_PDF"
                  ? "[ GENERATING ... ]"
                  : "[ ACKNOWLEDGEMENT PDF ]"}
              </Button>
            ) : null}
            {showCloseAction ? (
              <Button
                type="button"
                variant="danger"
                disabled={busyAction !== null}
                onClick={() => {
                  setCloseError(null);
                  setCloseOpen(true);
                }}
              >
                [ CLOSE SHORT ]
              </Button>
            ) : null}
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSave()}
              >
                {busyAction === "SAVE" ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : null}
            {showEnter ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleEnter()}
              >
                {busyAction === "ENTER" ? "[ ENTERING ... ]" : "[ ENTER ]"}
              </Button>
            ) : null}
            {showPlan ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handlePlan()}
              >
                {busyAction === "PLAN" ? "[ PLANNING ... ]" : "[ PLAN ]"}
              </Button>
            ) : null}
            {showAcknowledge ? (
              <Button
                type="button"
                variant="primary"
                disabled={!ackEnabled}
                onClick={() => void handleAcknowledgeClick()}
              >
                {busyAction === "ACK" ? "[ WORKING ... ]" : "[ ACKNOWLEDGE ]"}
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
            <p>Use [ PLAN ] and switch to Planned to save incomplete work.</p>
          ) : null}
        </div>
      ) : null}

      <WorkflowStrip steps={workflowSteps} label="Sales order workflow" />

      <div className="document-layout">
        <div className="stack">
          <section className="form-section" aria-labelledby="so-header-title">
            <div className="form-section-head">
              <span className="ordinal">01</span>
              <h2 id="so-header-title">ORDER HEADER</h2>
              <span className="panel-meta">
                {detail?.warehouse_code ?? "GBP"}
              </span>
            </div>
            <div className="form-grid">
              <LookupField
                id="so-customer"
                label="CUSTOMER"
                required={status === 20 || (isNew && intendedStatus === 20)}
                value={customerDisplay}
                placeholder="SELECT CUSTOMER"
                disabled={!editable}
                hint={
                  customerOnHold
                    ? "[ ON HOLD ] CREDIT HOLD BLOCKS STRICT ENTRY AND ACKNOWLEDGMENT · ACTIVE CUSTOMERS ONLY · PICKED, NEVER TYPED"
                    : "ACTIVE CUSTOMERS ONLY · PICKED, NEVER TYPED"
                }
                onBrowse={() => setCustomerPickerOpen(true)}
                onClear={
                  editable
                    ? () => {
                        setCustomerId("");
                        setIsDirty(true);
                      }
                    : undefined
                }
              />
              <Field
                label="WAREHOUSE"
                htmlFor="so-warehouse"
                required={status === 20 || (isNew && intendedStatus === 20)}
              >
                <Select
                  id="so-warehouse"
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
              <Field label="ORDER DATE" htmlFor="so-order-date" required>
                <Input
                  id="so-order-date"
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
                label="REQUIRED DATE"
                htmlFor="so-required-date"
                required={status === 20 || (isNew && intendedStatus === 20)}
                hint={leadtimeHint}
              >
                <Input
                  id="so-required-date"
                  type="date"
                  aria-label="Required date"
                  disabled={!editable}
                  value={requiredDate}
                  onChange={(event) => {
                    requiredTouchedRef.current = true;
                    setRequiredDate(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              <Field
                label="DUE DATE"
                htmlFor="so-due-date"
                hint="FROM PAYMENT TERMS · SET BY THE SERVER ON SAVE"
              >
                <Input
                  id="so-due-date"
                  aria-label="Due date"
                  readOnly
                  disabled
                  value={detail?.due_date ?? ""}
                  placeholder="—"
                />
              </Field>
              <Field label="TERMS" htmlFor="so-terms">
                <Select
                  id="so-terms"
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
              <LookupField
                id="so-price-list"
                label="PRICE LIST"
                value={priceListDisplay}
                placeholder="GROUP DEFAULT / RETAIL"
                disabled={!editable}
                hint="OPTIONAL · ORDER-HEADER OVERRIDE OF THE GROUP DEFAULT LIST."
                onBrowse={() => setPriceListPickerOpen(true)}
                onClear={
                  editable
                    ? () => {
                        setPriceListId("");
                        setIsDirty(true);
                      }
                    : undefined
                }
              />
              <Field label="REFERENCE" htmlFor="so-reference">
                <Input
                  id="so-reference"
                  aria-label="Reference"
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={reference}
                  placeholder="E.G. CUSTOMER PO REF"
                  onChange={(event) => {
                    setReference(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              {isNew ? (
                <Field label="STATUS" htmlFor="so-status-toggle">
                  <SegmentedControl
                    label="Sales order status"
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
            <div className="panel-body">
              <p className="cell-sub" data-testid="so-delivery-note">
                DELIVERY ADDRESS DEFAULTS FROM THE CUSTOMER POSTAL ADDRESS AND
                CAN BE EDITED PER ORDER.
              </p>
            </div>
            <div className="form-grid">
              <Field label="DELIVERY LINE 1" htmlFor="so-delivery-line1">
                <Input
                  id="so-delivery-line1"
                  aria-label="Delivery address line 1"
                  autoComplete="off"
                  maxLength={200}
                  disabled={!editable}
                  value={delivery.line1}
                  onChange={(event) => updateDelivery({ line1: event.target.value })}
                />
              </Field>
              <Field label="DELIVERY LINE 2" htmlFor="so-delivery-line2">
                <Input
                  id="so-delivery-line2"
                  aria-label="Delivery address line 2"
                  autoComplete="off"
                  maxLength={200}
                  disabled={!editable}
                  value={delivery.line2}
                  onChange={(event) => updateDelivery({ line2: event.target.value })}
                />
              </Field>
              <Field label="DELIVERY CITY" htmlFor="so-delivery-city">
                <Input
                  id="so-delivery-city"
                  aria-label="Delivery city"
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={delivery.city}
                  onChange={(event) => updateDelivery({ city: event.target.value })}
                />
              </Field>
              <Field label="DELIVERY COUNTY" htmlFor="so-delivery-county">
                <Input
                  id="so-delivery-county"
                  aria-label="Delivery county"
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={delivery.county}
                  onChange={(event) => updateDelivery({ county: event.target.value })}
                />
              </Field>
              <Field label="DELIVERY POSTCODE" htmlFor="so-delivery-postcode">
                <Input
                  id="so-delivery-postcode"
                  aria-label="Delivery postcode"
                  autoComplete="off"
                  maxLength={20}
                  disabled={!editable}
                  value={delivery.postcode}
                  onChange={(event) => updateDelivery({ postcode: event.target.value })}
                />
              </Field>
              <Field label="DELIVERY COUNTRY" htmlFor="so-delivery-country">
                <Input
                  id="so-delivery-country"
                  aria-label="Delivery country code"
                  autoComplete="off"
                  maxLength={2}
                  disabled={!editable}
                  value={delivery.country}
                  onChange={(event) => updateDelivery({ country: event.target.value })}
                />
              </Field>
            </div>
          </section>

          <Panel aria-labelledby="so-lines-title">
            <PanelHead
              title="ORDER LINES"
              id="so-lines-title"
              meta={`${String(assessment.pickedCount).padStart(2, "0")} LINES`}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table order-lines-table">
                <caption className="sr-only">
                  Sales order lines with SKU, description, type, quantity,
                  unit price, discount, line total, VAT and fulfilment state.
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="col-sku">SKU</th>
                    <th scope="col">DESCRIPTION</th>
                    <th scope="col">TYPE</th>
                    <th scope="col" className="num col-qty">QTY</th>
                    <th scope="col" className="col-uom">UOM</th>
                    <th scope="col" className="num col-unit">UNIT PRICE</th>
                    <th scope="col" className="num col-disc">DISC %</th>
                    <th scope="col" className="num col-total">LINE TOTAL</th>
                    <th scope="col">VAT</th>
                    <th scope="col">FULFILMENT</th>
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
                    const priceError = Boolean(assessment.linePriceError[index]);
                    const discError = Boolean(assessment.lineDiscountError[index]);
                    const dimError = Boolean(assessment.lineDimensionError[index]);
                    const resolvedVat = resolveVatForLine(line);
                    const vatLabel = line.vatRatePct
                      ? `${resolvedVat?.code ?? vatCodeById.get(line.vatCodeId ?? "")?.code ?? "—"} · ${trimDecimalZeros(line.vatRatePct)}%`
                      : (resolvedVat?.code ?? "—");
                    const typeCode =
                      product?.type_code ?? line.productTypeCode;
                    const preview = previewByProductLine.get(line.key)?.data;
                    const previewError =
                      previewByProductLine.get(line.key)?.isError;
                    const deviated = dimensionDeviated(line);
                    const effectivePrice = effectiveUnitPrice(line);
                    return (
                      <tr key={line.key} className={qtyError ? "is-invalid" : undefined}>
                        <td className="col-sku">
                          {editable ? (
                            <div className="lookup-control">
                              <Input
                                id={`so-line-${index}-sku`}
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
                        <td>
                          {typeCode ? (
                            <span
                              className="cell-sub"
                              data-testid={`so-line-type-${index}`}
                            >
                              [ {typeCode.toUpperCase()} ]
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="num col-qty">
                          {editable ? (
                            <>
                              <Input
                                id={`so-line-${index}-quantity`}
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
                        <td className="col-uom">{line.uomCode || "—"}</td>
                        <td className="num col-unit">
                          {editable ? (
                            <>
                              <Input
                                id={`so-line-${index}-unit-price`}
                                aria-label={`Unit price for line ${index + 1}`}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={line.unitPrice}
                                autoComplete="off"
                                placeholder="RESOLVE"
                                aria-invalid={priceError ? true : undefined}
                                onChange={(event) =>
                                  updateLine(index, { unitPrice: event.target.value })
                                }
                              />
                              {preview && !line.unitPrice.trim() ? (
                                <p
                                  className="cell-sub"
                                  data-testid={`so-resolved-price-${index}`}
                                >
                                  {formatMoneyGBP(preview.unit_price)} ·{" "}
                                  {pricingSourceLabel(preview.source)}
                                  {preview.price_list_name
                                    ? ` · ${preview.price_list_name}`
                                    : ""}
                                  {preview.matched_min_qty
                                    ? ` · MIN QTY ${preview.matched_min_qty}`
                                    : ""}
                                </p>
                              ) : previewError ? (
                                <p className="cell-sub">
                                  PRICE RESOLVES ON SAVE
                                </p>
                              ) : null}
                            </>
                          ) : (
                            <span>
                              {formatMoneyGBP(
                                line.unitPrice.trim() || effectivePrice || "0",
                              )}
                              {line.priceSource ? (
                                <span className="cell-sub" data-testid={`so-price-source-${index}`}>
                                  {" "}
                                  · {pricingSourceLabel(line.priceSource)}
                                </span>
                              ) : null}
                            </span>
                          )}
                        </td>
                        <td className="num col-disc">
                          {editable ? (
                            <Input
                              id={`so-line-${index}-discount`}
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
                          data-testid={`so-line-total-${index}`}
                        >
                          {formatMoneyGBP(
                            lineNetAmount(
                              line.quantity,
                              effectivePrice,
                              line.discountPercent.trim() || "0",
                            ),
                          )}
                        </td>
                        <td>{vatLabel}</td>
                        <td>
                          <span
                            className="cell-sub"
                            data-testid={`so-line-fulfilment-${index}`}
                          >
                            [ {lineFulfilmentLabel(line.fulfilmentStatus)} ]
                          </span>
                        </td>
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
                                const selectId = `so-line-${index}-dimension-${dimension.code}`;
                                return (
                                  <Fragment key={dimension.id}>
                                    <span className="dimension-control">
                                      <label className="sr-only" htmlFor={selectId}>
                                        {dimension.code}
                                      </label>
                                      <Select
                                        id={selectId}
                                        aria-label={`${dimension.name} (${dimension.code}) for line ${index + 1}`}
                                        disabled={!editable || !canOverrideDimension}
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
                              {deviated ? (
                                <span className="dimension-control">
                                  <label
                                    className="sr-only"
                                    htmlFor={`so-line-${index}-dimension-reason`}
                                  >
                                    Dimension override reason for line {index + 1}
                                  </label>
                                  <Input
                                    id={`so-line-${index}-dimension-reason`}
                                    aria-label={`Dimension override reason for line ${index + 1}`}
                                    autoComplete="off"
                                    maxLength={500}
                                    placeholder="OVERRIDE REASON"
                                    value={line.dimensionReason}
                                    aria-invalid={dimError ? true : undefined}
                                    onChange={(event) =>
                                      updateLine(index, {
                                        dimensionReason: event.target.value,
                                      })
                                    }
                                  />
                                  {dimError ? (
                                    <p className="field-error">
                                      [!] OVERRIDE NEEDS A REASON
                                    </p>
                                  ) : null}
                                </span>
                              ) : null}
                              {!canOverrideDimension && editable ? (
                                <p className="cell-sub">
                                  DEFAULTS READ-ONLY · OVERRIDE NEEDS
                                  accounting:dimension:override
                                </p>
                              ) : null}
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
                {detail && (detail.status === 30 || detail.status >= 40) && detail.status !== 99 ? (
                  <p className="doc-summary-note" data-testid="so-acknowledged-note">
                    ACKNOWLEDGED {detail.acknowledged_at ? formatTimestamp(detail.acknowledged_at) : ""} · {detail.acknowledged_by ?? ""}
                  </p>
                ) : null}
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>SUBTOTAL</dt>
                    <dd data-testid="so-subtotal">{formatMoneyGBP(shownSubtotal)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>VAT</dt>
                    <dd data-testid="so-vat">
                      {shownVat === null ? "—" : formatMoneyGBP(shownVat)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>CHARGES NET</dt>
                    <dd data-testid="so-charges-net">
                      {formatMoneyGBP(shownChargesNet)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>VAT ON CHARGES</dt>
                    <dd data-testid="so-charges-vat">
                      {formatMoneyGBP(shownChargesVat)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>TOTAL</dt>
                    <dd data-testid="so-grand-total">
                      {shownGrand === null ? "—" : formatMoneyGBP(shownGrand)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          <SharedChargesPanel
            side="SALES"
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

          {detail && (canViewAllocations || canViewShipments) ? (
            <AllocationSection
              salesOrderId={detail.id}
              status={detail.status}
              lines={detail.lines}
              canViewAllocations={canViewAllocations}
              canAllocate={canAllocate}
              canRelease={canReleaseAllocation}
              canCreateShipment={canCreateShipment}
              canViewShipments={canViewShipments}
            />
          ) : null}

          {detail &&
          detail.status >= 30 &&
          detail.status !== 99 &&
          (canViewInvoices || canCreateInvoice) ? (
            <Panel aria-labelledby="so-invoicing-title">
              <PanelHead
                title="INVOICING"
                id="so-invoicing-title"
                meta={
                  detail.status >= 90
                    ? "CLOSED — SHIPPED AND INVOICED"
                    : "PROGRESS"
                }
              />
              <PanelBody>
                <dl>
                  {detail.lines.map((line) => (
                    <div className="kv" key={line.id}>
                      <dt>
                        <span className="sku">{line.product_sku}</span> LINE{" "}
                        {line.line_number} INVOICED
                      </dt>
                      <dd data-testid={`so-invoiced-${line.id}`}>
                        {formatQuantity(line.quantity_invoiced)} OF{" "}
                        {formatQuantity(line.quantity)} ORDERED
                        {line.fulfilment_status === "invoiced" ||
                        compareDecimalStrings(
                          line.quantity_invoiced,
                          line.quantity,
                        ) >= 0
                          ? " · INVOICED"
                          : ""}
                      </dd>
                    </div>
                  ))}
                  <div className="kv">
                    <dt>LINKED INVOICES</dt>
                    <dd data-testid="so-linked-invoices">
                      {canViewInvoices &&
                      (linkedInvoicesQuery.data?.data ?? []).length > 0
                        ? (linkedInvoicesQuery.data?.data ?? []).map(
                            (row, index) => (
                              <span key={row.id}>
                                {index > 0 ? " · " : ""}
                                <Link
                                  className="row-link"
                                  to="/sales/sales-invoices/$salesInvoiceId"
                                  params={{ salesInvoiceId: row.id }}
                                >
                                  {row.document_number}
                                </Link>
                              </span>
                            ),
                          )
                        : "— NONE YET"}
                    </dd>
                  </div>
                  {detail.status >= 90 ? (
                    <div className="kv">
                      <dt>OPERATIONAL CLOSE</dt>
                      <dd data-testid="so-operational-close">
                        CLOSED [ 90 ] — SHIPPED AND INVOICED; PAYMENT IS
                        TRACKED ON THE INVOICES
                      </dd>
                    </div>
                  ) : null}
                </dl>
                {canCreateInvoice &&
                detail.lines.some(
                  (line) =>
                    NON_STOCK_PRODUCT_TYPE_CODES.has(
                      line.product_type_code.toUpperCase(),
                    ) &&
                    compareDecimalStrings(
                      addDecimalStrings(
                        line.quantity_invoiced,
                        line.quantity_closed,
                      ),
                      line.quantity,
                    ) < 0,
                ) ? (
                  <div className="form-actions">
                    <Link
                      className="btn btn-primary"
                      to="/sales/sales-invoices/from-sales-order/$salesOrderId"
                      params={{ salesOrderId: detail.id }}
                      data-testid="so-create-invoice"
                    >
                      [ CREATE INVOICE ]
                    </Link>
                    <span className="cell-sub">
                      NON-STOCK LINES ONLY — STOCK LINES INVOICE FROM THEIR
                      DISPATCHED SHIPMENT
                    </span>
                  </div>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label="Sales order rail">
          {editable ? (
            <Panel aria-labelledby="so-checks-title">
              <PanelHead title="DOCUMENT CHECKS" id="so-checks-title" meta="LIVE" />
              <PanelBody>
                <ul className="checks-list">
                  {[
                    { label: "CUSTOMER", ok: assessment.customerOk },
                    { label: "LINES", ok: assessment.linesOk },
                    { label: "QUANTITIES", ok: assessment.quantitiesOk },
                    { label: "REQUIRED DATE", ok: assessment.requiredDateOk },
                    { label: "DIMENSIONS", ok: assessment.dimensionsOk },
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
                {!assessment.strictOk && status === 20 ? (
                  <p className="checks-note">ACKNOWLEDGE BLOCKED WHILE ERRORS EXIST</p>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="so-customer-card-title">
            <PanelHead title="CUSTOMER" id="so-customer-card-title" meta="PARTNER" />
            <PanelBody>
              <p className="rail-name">
                {liveCustomerForDisplay?.name ?? detail?.customer_name ?? "—"}
              </p>
              {customerId ? (
                <p data-testid="so-customer-hold-indicator">
                  {customerOnHold ? (
                    <StatusPill tone="danger">ON HOLD</StatusPill>
                  ) : (
                    <span className="cell-sub">[ NOT ON HOLD ]</span>
                  )}
                </p>
              ) : null}
              <dl>
                <div className="kv">
                  <dt>CONTACT</dt>
                  <dd>{liveCustomerForDisplay?.email ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>PHONE</dt>
                  <dd>{liveCustomerForDisplay?.phone ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>TERMS</dt>
                  <dd>{termLabel(paymentTermId || detail?.payment_term_id || null)}</dd>
                </div>
                <div className="kv">
                  <dt>CREDIT LIMIT</dt>
                  <dd>
                    {liveCustomerForDisplay?.credit_limit
                      ? formatMoneyGBP(liveCustomerForDisplay.credit_limit)
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>WARN ONLY</dt>
                  <dd>{customerWarnOnly ? "YES" : "NO"}</dd>
                </div>
                <div className="kv">
                  <dt>LOCATION</dt>
                  <dd>
                    {[
                      liveCustomerForDisplay?.city ?? detail?.customer_city,
                      liveCustomerForDisplay?.postcode ?? detail?.customer_postcode,
                    ]
                      .filter(Boolean)
                      .join(" ") || "—"}
                  </dd>
                </div>
              </dl>
              {customerId ? (
                <Link
                  className="row-link"
                  to="/master-data/customers/$customerId"
                  params={{ customerId }}
                >
                  [ VIEW CUSTOMER ]
                </Link>
              ) : null}
              {customerId && canHoldCustomer ? (
                <div className="form-actions">
                  <Button
                    type="button"
                    variant="danger"
                    disabled={holdBusy}
                    onClick={() => {
                      setHoldError(null);
                      setHoldOpen(true);
                    }}
                  >
                    {customerOnHold ? "[ UNHOLD ]" : "[ HOLD ]"}
                  </Button>
                </div>
              ) : null}
            </PanelBody>
          </Panel>

          {detail && detail.status >= 30 && detail.status !== 99 ? (
            <Panel aria-labelledby="so-credit-title">
              <PanelHead title="CREDIT OUTCOME" id="so-credit-title" meta="AT ACK" />
              <PanelBody>
                <dl>
                  <div className="kv">
                    <dt>ACKNOWLEDGED</dt>
                    <dd>
                      {detail.acknowledged_at
                        ? `${formatTimestamp(detail.acknowledged_at)} · ${detail.acknowledged_by ?? ""}`
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>EXPOSURE AT ACK</dt>
                    <dd data-testid="so-credit-exposure-at-ack">
                      {formatMoneyGBP(
                        ackOutcome?.credit_exposure ??
                          detail.credit_exposure_at_acknowledgement ??
                          "0",
                      )}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>OVERRIDE USED</dt>
                    <dd data-testid="so-credit-override-at-ack">
                      {ackOutcome
                        ? ackOutcome.credit_override_used
                          ? "YES"
                          : "NO"
                        : detail.credit_override_reason
                          ? "YES"
                          : "NO"}
                    </dd>
                  </div>
                </dl>
                {detail.credit_override_reason ? (
                  <p className="cell-sub">
                    REASON: {detail.credit_override_reason} ·{" "}
                    {detail.credit_override_by ?? ""}
                  </p>
                ) : null}
                {ackOutcome?.credit_warning ? (
                  <p className="cell-sub" data-testid="so-credit-warning-at-ack">
                    [!] {ackOutcome.credit_warning}
                  </p>
                ) : null}
                {ackOutcome ? (
                  <p className="cell-sub" data-testid="so-allocation-at-ack">
                    ALLOCATION: {ackOutcome.allocation_requested_lines} REQUESTED
                    · {ackOutcome.allocation_allocated_lines} ALLOCATED ·{" "}
                    {ackOutcome.allocation_shortfall_lines} SHORTFALL — SEE
                    THE ALLOCATIONS SECTION BELOW FOR DETAIL.
                  </p>
                ) : (
                  <p className="cell-sub">
                    ALLOCATION COUNTS ARE SHOWN IN THE ACKNOWLEDGMENT RESULT.
                  </p>
                )}
                <p className="cell-sub">
                  ACKNOWLEDGMENT PDF IS NOT GENERATED YET — THE CONFIRMATION
                  IS RECORDED WITH ACTOR AND TIME.
                </p>
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="so-audit-title">
            <PanelHead title="AUDIT TRAIL" id="so-audit-title" meta="EVENTS" />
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
              recordType="sales_order"
              recordId={detail.id}
              canUpload={editable}
            />
          ) : null}
        </aside>
      </div>

      <EntityPicker
        open={customerPickerOpen}
        title="SELECT CUSTOMER"
        searchLabel="Search customers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active customers that sales orders can be raised against. On-hold customers are flagged."
        records={customers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={salesCustomerPickerColumns(termLabel)}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "THE CUSTOMER LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={customerId ? [customerId] : []}
        emptyMessage="NO ACTIVE CUSTOMERS"
        onSelect={(row) => handleCustomerSelect(row.id)}
        onClose={() => setCustomerPickerOpen(false)}
      />

      <EntityPicker
        open={priceListPickerOpen}
        title="SELECT PRICE LIST"
        searchLabel="Search price lists"
        searchPlaceholder="SEARCH NAME"
        caption="Active price lists that can headline an order."
        records={priceLists}
        getKey={(row) => row.id}
        getSearchText={(row) => row.name}
        columns={[
          { key: "name", header: "PRICE LIST", render: (row) => row.name },
          {
            key: "status",
            header: "STATUS",
            render: (row) => (row.is_active ? "ACTIVE" : "INACTIVE"),
          },
        ]}
        loading={priceListsQuery.isPending}
        error={
          priceListsQuery.isError
            ? "THE PRICE LIST CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={priceListId ? [priceListId] : []}
        emptyMessage="NO PRICE LISTS"
        onSelect={(row) => {
          setPriceListId(row.id);
          setIsDirty(true);
          setPriceListPickerOpen(false);
        }}
        onClose={() => setPriceListPickerOpen(false)}
      />

      <EntityPicker
        open={productPickerIndex !== null}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Active products that can be ordered, including service and charge lines."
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
            key: "type",
            header: "TYPE",
            render: (row: ProductRecord) => row.type_code ?? "—",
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
          open={closeOpen}
          title="CLOSE SHORT"
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note="THE OPEN QUANTITY IS CLOSED SHORT AND CANNOT BE FULFILLED AGAIN. THE ORDER MOVES TO CLOSED."
          confirmLabel="[ CLOSE SHORT ]"
          busyLabel="[ CLOSING ... ]"
          busy={closeBusy}
          error={closeError}
          onConfirm={(reason) => void handleCloseConfirm(reason)}
          onClose={() => {
            if (!closeBusy) {
              setCloseOpen(false);
              setCloseError(null);
            }
          }}
        />
      ) : null}

      {detail ? (
        <ReasonDialog
          open={cancelOpen}
          title="CANCEL SALES ORDER"
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note="THE ORDER BECOMES CANCELLED AND CANNOT BE EDITED. ACTIVE ALLOCATIONS ARE RELEASED."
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

      {customerId ? (
        <ReasonDialog
          open={holdOpen}
          title={customerOnHold ? "RELEASE CREDIT HOLD" : "PLACE ON CREDIT HOLD"}
          subject={customerDisplay || undefined}
          note={
            customerOnHold
              ? "RELEASING THE HOLD ALLOWS NEW STRICT ORDERS AND ACKNOWLEDGMENTS FOR THIS CUSTOMER."
              : "A HOLD BLOCKS NEW STRICT ORDERS AND ACKNOWLEDGMENTS FOR THIS CUSTOMER. HISTORY IS UNCHANGED."
          }
          confirmLabel={customerOnHold ? "[ UNHOLD ]" : "[ HOLD ]"}
          busyLabel="[ SAVING ... ]"
          busy={holdBusy}
          error={holdError}
          onConfirm={(reason) => void handleHoldConfirm(reason)}
          onClose={() => {
            if (!holdBusy) {
              setHoldOpen(false);
              setHoldError(null);
            }
          }}
        />
      ) : null}

      <CreditPanel
        open={ackOpen}
        customerLabelText={customerDisplay || detail?.customer_name || "—"}
        creditLimit={creditLimitForPanel}
        warnOnly={customerWarnOnly}
        onHold={customerOnHold}
        orderTotal={detail?.grand_total ?? shownGrand ?? "0"}
        canOverride={canOverrideCredit}
        busy={ackBusy}
        error={ackError}
        blocked={ackBlocked}
        result={ackResult}
        onConfirm={(reason) => void handleAckConfirm(reason)}
        onClose={() => {
          if (!ackBusy) {
            setAckOpen(false);
          }
        }}
      />
    </>
  );
}
