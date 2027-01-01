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
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { WorkflowStrip, type WorkflowStep } from "@/components/ui/workflow-strip";
import { duplicateLineAt } from "@/lib/copy-line";
import { AttachmentsPanel } from "@/features/attachments/attachments-panel";
import type { FulfilmentMethodOut } from "@/features/fulfilment-methods/api";
import { fulfilmentMethodSummary } from "@/features/fulfilment-methods/labels";
import {
  companyDefaultFulfilmentMethodQueryOptions,
  fulfilmentMethodsQueryOptions,
} from "@/features/fulfilment-methods/queries";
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
import { DimensionLineModal } from "@/features/ledger/dimension-line-modal";
import {
  countSetDimensions,
  dimensionValuesDiffer,
} from "@/features/ledger/dimension-line-modal-utils";
import type { CustomerDeliveryAddressOut } from "@/features/partners/api";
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
  fetchDefaultDeliveryAddress,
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
import { BillingAddressPanel } from "./billing-address-panel";
import { CreditPanel, type CreditBlockedInfo } from "./credit-panel";
import { DeliveryAddressPicker } from "./delivery-address-picker";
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
import { t, tn, tx } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";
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
  /** `sales:order:create` — shows Copy on an existing order. */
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

/** Fresh draft-line identity; every line key and every copy gets its own. */
function nextLineKey(): string {
  draftLineCounter += 1;
  return `so-line-${draftLineCounter}`;
}

function blankLine(): DraftLine {
  return {
    key: nextLineKey(),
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
  return dimensionValuesDiffer(line.dimensions, line.dimensionsInitial);
}

function draftLineFromServer(line: SalesOrderLineOut): DraftLine {
  const dimensions = dimensionsFromLine(line.dimensions);
  return {
    key: nextLineKey(),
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
  fulfilmentMethodId: string;
  orderDate: string;
  requiredDate: string;
  paymentTermId: string;
  priceListId: string;
  reference: string;
  delivery: DeliveryDraft;
  savedAddress: SavedAddressRef | null;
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

/** The saved address behind the delivery fields; null means a one-off (CDA-04). */
interface SavedAddressRef {
  id: string;
  name: string;
}

const EMPTY_DELIVERY: DeliveryDraft = {
  line1: "",
  line2: "",
  city: "",
  county: "",
  postcode: "",
  country: "",
};

function deliveryFromDetail(detail: SalesOrderOut): DeliveryDraft {
  return {
    line1: detail.delivery_address_line1 ?? "",
    line2: detail.delivery_address_line2 ?? "",
    city: detail.delivery_city ?? "",
    county: detail.delivery_county ?? "",
    postcode: detail.delivery_postcode ?? "",
    country: detail.delivery_country_code ?? "",
  };
}

function deliveryFromAddress(address: CustomerDeliveryAddressOut): DeliveryDraft {
  return {
    line1: address.address_line1 ?? "",
    line2: address.address_line2 ?? "",
    city: address.city ?? "",
    county: address.county ?? "",
    postcode: address.postcode ?? "",
    country: address.country_code ?? "",
  };
}

function draftFromDetail(detail: SalesOrderOut): DetailDraft {
  return {
    customerId: detail.customer_id ?? "",
    warehouseId: detail.warehouse_id ?? "",
    fulfilmentMethodId: detail.fulfilment_method_id ?? "",
    orderDate: detail.order_date,
    requiredDate: detail.required_date ?? "",
    paymentTermId: detail.payment_term_id ?? "",
    priceListId: detail.price_list_id ?? "",
    reference: detail.reference ?? "",
    delivery: deliveryFromDetail(detail),
    savedAddress: detail.delivery_address_id
      ? {
          id: detail.delivery_address_id,
          name: detail.delivery_address_name ?? t("sales.saved-address", "Saved address"),
        }
      : null,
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
 * not landed, so the stub counts are labelled honestly).
 * Acknowledged orders offer the acknowledgement PDF (feature 28).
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
  const [fulfilmentMethodId, setFulfilmentMethodId] = useState("");
  const [fulfilmentMethodPickerOpen, setFulfilmentMethodPickerOpen] =
    useState(false);
  const [orderDate, setOrderDate] = useState(() => todayISODate());
  const [requiredDate, setRequiredDate] = useState("");
  const [paymentTermId, setPaymentTermId] = useState("");
  const [priceListId, setPriceListId] = useState("");
  const [reference, setReference] = useState("");
  const [delivery, setDelivery] = useState<DeliveryDraft>(EMPTY_DELIVERY);
  const [savedAddress, setSavedAddress] = useState<SavedAddressRef | null>(null);
  // The customer whose default address is still loading. The ref answers a
  // late response or a save before React has rendered again.
  const [defaultPending, setDefaultPending] = useState(false);
  const pendingDefaultRef = useRef<string | null>(null);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [deliveryPickerOpen, setDeliveryPickerOpen] = useState(false);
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
  // Issue 46: line dimensions (and the override reason) edit in the shared
  // pop-out modal; the reason draft lives here so Cancel discards it too.
  const [dimensionsLineIndex, setDimensionsLineIndex] = useState<number | null>(
    null,
  );
  const [modalDimensionReason, setModalDimensionReason] = useState("");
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
  const methodTouchedRef = useRef(false);

  /** Settle the delivery fields, dropping any default still on its way. */
  const settleDelivery = useCallback(
    (values: DeliveryDraft, saved: SavedAddressRef | null) => {
      pendingDefaultRef.current = null;
      setDefaultPending(false);
      setDeliveryError(null);
      setDelivery(values);
      setSavedAddress(saved);
    },
    [],
  );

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
      setFulfilmentMethodId(draft.fulfilmentMethodId);
      setOrderDate(draft.orderDate);
      setRequiredDate(draft.requiredDate);
      setPaymentTermId(draft.paymentTermId);
      setPriceListId(draft.priceListId);
      setReference(draft.reference);
      settleDelivery(draft.delivery, draft.savedAddress);
      setLines(
        EDITABLE_STATUSES.includes(data.status) && draft.lines.length === 0
          ? [blankLine()]
          : draft.lines,
      );
      setCharges(draft.charges);
      setIsDirty(false);
    },
    [settleDelivery],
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
  const fulfilmentMethodsQuery = useQuery(
    fulfilmentMethodsQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const fulfilmentMethods = useMemo(
    () => fulfilmentMethodsQuery.data?.data ?? [],
    [fulfilmentMethodsQuery.data?.data],
  );
  const companyDefaultMethodQuery = useQuery(
    companyDefaultFulfilmentMethodQueryOptions(),
  );
  const companyDefaultMethod = companyDefaultMethodQuery.data ?? null;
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
    ? t(
      "sales.defaults-to-today-sales-leadtime-days-days-sales-lead",
      "Defaults to today + {salesLeadtimeDays} days (sales lead time)",
      { salesLeadtimeDays: salesLeadtimeDays ?? 5 },
    )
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
  const resolvedFulfilmentMethodId =
    fulfilmentMethodId ||
    (isNew ? (companyDefaultMethod?.id ?? "") : "");
  const selectedMethodRecord: FulfilmentMethodOut | null =
    fulfilmentMethods.find((row) => row.id === resolvedFulfilmentMethodId) ??
    null;
  const detailMethodSnapshot =
    detail &&
    detail.fulfilment_method_id === resolvedFulfilmentMethodId &&
    detail.fulfilment_method_name
      ? detail
      : null;
  const methodName =
    detailMethodSnapshot?.fulfilment_method_name ??
    selectedMethodRecord?.name ??
    "";
  const methodSummary = detailMethodSnapshot
    ? fulfilmentMethodSummary({
        allocation_mode: detailMethodSnapshot.fulfilment_allocation_mode ?? "",
        ship_complete: detailMethodSnapshot.fulfilment_ship_complete ?? false,
        non_stock_invoicing:
          detailMethodSnapshot.fulfilment_non_stock_invoicing ?? "",
        invoice_timing: detailMethodSnapshot.fulfilment_invoice_timing ?? "",
      })
    : selectedMethodRecord
      ? fulfilmentMethodSummary(selectedMethodRecord)
      : "";
  const methodLocked =
    !isNew && status !== null && ![10, 20, 30].includes(status);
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
            ? t("sales.not-sent", "Not sent")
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
    throw new Error(t(
      "common.the-record-etag-is-not-available-reload",
      "The record ETag is not available. Reload the record and try again.",
    ));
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

  /**
   * The values a saved address gives this order. An order keeps the address
   * it was saved with, so choosing the same one again does not refresh it
   * (CDA-05).
   */
  const deliveryForAddress = (
    address: CustomerDeliveryAddressOut,
  ): DeliveryDraft =>
    detail &&
    detail.customer_id === address.customer_id &&
    detail.delivery_address_id === address.id
      ? deliveryFromDetail(detail)
      : deliveryFromAddress(address);

  const deliveryPayload = async () => {
    let saved = savedAddress;
    let values = delivery;
    const pendingCustomerId = pendingDefaultRef.current;
    if (pendingCustomerId) {
      const address = await fetchDefaultDeliveryAddress(
        queryClient,
        pendingCustomerId,
      );
      saved = address ? { id: address.id, name: address.name } : null;
      values = address ? deliveryForAddress(address) : EMPTY_DELIVERY;
      settleDelivery(values, saved);
    }
    if (saved) {
      return { delivery_address_id: saved.id };
    }
    return {
      delivery_address_id: null,
      delivery_address_line1: values.line1.trim() || null,
      delivery_address_line2: values.line2.trim() || null,
      delivery_city: values.city.trim() || null,
      delivery_county: values.county.trim() || null,
      delivery_postcode: values.postcode.trim() || null,
      delivery_country_code: values.country.trim() || null,
    };
  };

  const headerPayload = async (mode: "strict" | "planned") => ({
    customer_id: customerId || null,
    warehouse_id: warehouseId || null,
    ...(resolvedFulfilmentMethodId
      ? { fulfilment_method_id: resolvedFulfilmentMethodId }
      : {}),
    order_date: orderDate || null,
    required_date: requiredDate.trim() || null,
    payment_term_id: paymentTermId || null,
    price_list_id: priceListId || null,
    reference: reference.trim() || null,
    ...(await deliveryPayload()),
    lines: buildLinePayloads(mode),
    charges: buildChargePayloads(),
  });

  /** Core save orchestration; throws on failure so enter/ack can chain. */
  const saveSalesOrder = async (): Promise<SalesOrderOut> => {
    if (!resolvedFulfilmentMethodId) {
      throw new Error(t("sales.choose-a-fulfilment-method", "Choose a fulfilment method."));
    }
    if (isNew) {
      const mode = intendedStatus === 10 ? "planned" : "strict";
      const result = await createSalesOrderAndInvalidate(queryClient, {
        initial_status: intendedStatus,
        ...(await headerPayload(mode)),
      });
      applyResult(result);
      return result.data;
    }
    if (!detail) {
      throw new Error(t("sales.the-sales-order-is-not-loaded", "The sales order is not loaded."));
    }
    const mode = detail.status === 10 ? "planned" : "strict";
    const patched = await updateSalesOrderAndInvalidate(
      queryClient,
      detail.id,
      await headerPayload(mode),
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
          ? t("sales.sales-order-planned", "Sales order planned.")
          : t("sales.sales-order-saved", "Sales order saved."),
      );
      if (isNew) {
        void navigate({
          to: "/sales/sales-orders/$salesOrderId",
          params: { salesOrderId: saved.id },
          replace: true,
        });
      }
    } catch (error) {
      surfaceError(error, t("sales.the-sales-order-could-not-be-saved", "The sales order could not be saved."));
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
        t(
          "sales.order-copied-new-draft-document-number-opened",
          "Order copied. New draft {documentNumber} opened.",
          { documentNumber: copied.data.document_number },
        ),
      );
      void navigate({
        to: "/sales/sales-orders/$salesOrderId",
        params: { salesOrderId: copied.data.id },
      });
    } catch (error) {
      surfaceError(error, t("sales.the-sales-order-could-not-be-copied", "The sales order could not be copied."));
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
      showToast(t("sales.acknowledgement-pdf-saved-to-attachments", "Acknowledgement PDF saved to attachments."));
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    } catch (error) {
      surfaceError(error, t(
        "sales.the-acknowledgement-pdf-could-not-be-generated",
        "The acknowledgement PDF could not be generated.",
      ));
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
          await headerPayload("planned"),
          currentEtag(),
        );
        applyResult(patched);
      }
      const entered = await enterSalesOrderAndInvalidate(queryClient, detail.id);
      applyResult(entered);
      showToast(t("sales.sales-order-entered", "Sales order entered."));
    } catch (error) {
      surfaceError(error, t("sales.the-sales-order-could-not-be-entered", "The sales order could not be entered."));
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
        // Built first: the draft is complete before the order changes status.
        const payload = await headerPayload("planned");
        const planned = await planSalesOrderAndInvalidate(queryClient, detail.id);
        applyResult(planned, { resetDraft: false });
        const patchedEtag = planned.etag ?? `"${planned.data.version}"`;
        const patched = await updateSalesOrderAndInvalidate(
          queryClient,
          detail.id,
          payload,
          patchedEtag,
        );
        applyResult(patched);
      } else {
        const planned = await planSalesOrderAndInvalidate(queryClient, detail.id);
        applyResult(planned);
      }
      showToast(t("sales.sales-order-planned", "Sales order planned."));
    } catch (error) {
      surfaceError(error, t("sales.the-sales-order-could-not-be-planned", "The sales order could not be planned."));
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
      surfaceError(error, t("sales.the-sales-order-could-not-be-saved", "The sales order could not be saved."));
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
      showToast(t("sales.sales-order-acknowledged", "Sales order acknowledged."));
    } catch (error) {
      const reason = detailString(error, "reason");
      if (reason === "credit_limit_exceeded") {
        setAckBlocked({
          exposure: detailString(error, "credit_exposure") ?? "0",
          limit: detailString(error, "credit_limit") ?? "0",
        });
      }
      setAckError(
        apiErrorMessage(error, t(
          "sales.the-sales-order-could-not-be-acknowledged",
          "The sales order could not be acknowledged.",
        )),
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
      showToast(t("sales.sales-order-cancelled", "Sales order cancelled."));
    } catch (error) {
      setCancelError(
        ledgerErrorMessage(error, t("sales.the-sales-order-could-not-be-cancelled", "The sales order could not be cancelled.")),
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
      showToast(t("sales.sales-order-closed-short", "Sales order closed short."));
    } catch (error) {
      setCloseError(
        ledgerErrorMessage(error, t("sales.the-sales-order-could-not-be-closed", "The sales order could not be closed short.")),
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
      showToast(customerOnHold ? t("sales.customer-unheld", "Customer unheld.") : t("sales.customer-on-hold", "Customer on hold."));
    } catch (error) {
      setHoldError(
        ledgerErrorMessage(error, t("sales.the-customer-hold-could-not-be-saved", "The customer hold could not be saved.")),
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

  // Issue 46: open the shared dimension modal on a copy of the line's
  // choices and override reason; only Confirm writes the copies back.
  const openDimensionModal = (index: number) => {
    const line = lines[index];
    if (!line) {
      return;
    }
    setModalDimensionReason(line.dimensionReason);
    setDimensionsLineIndex(index);
  };

  const modalDimensionLine =
    dimensionsLineIndex !== null ? lines[dimensionsLineIndex] : undefined;

  const updateDelivery = (patch: Partial<DeliveryDraft>) => {
    // Typing makes it a one-off address for this order only (CDA-04).
    settleDelivery({ ...delivery, ...patch }, null);
    setIsDirty(true);
  };

  const handleDeliveryAddressSelect = (address: CustomerDeliveryAddressOut) => {
    settleDelivery(deliveryForAddress(address), {
      id: address.id,
      name: address.name,
    });
    setIsDirty(true);
  };

  const loadDefaultAddress = async (forCustomerId: string) => {
    settleDelivery(EMPTY_DELIVERY, null);
    pendingDefaultRef.current = forCustomerId;
    setDefaultPending(true);
    try {
      const address = await fetchDefaultDeliveryAddress(
        queryClient,
        forCustomerId,
      );
      if (pendingDefaultRef.current !== forCustomerId) return;
      settleDelivery(
        address ? deliveryForAddress(address) : EMPTY_DELIVERY,
        address ? { id: address.id, name: address.name } : null,
      );
    } catch (error) {
      // Still pending: saving tries again, so a one-off is never sent instead.
      if (pendingDefaultRef.current !== forCustomerId) return;
      setDefaultPending(false);
      setDeliveryError(
        apiErrorMessage(
          error,
          t(
            "sales.the-default-delivery-address-could-not-be",
            "The default delivery address could not be loaded. Pick or type one, or save to try again.",
          ),
        ),
      );
    }
  };

  const prefillDimensions = useCallback(
    async (lineKey: string, product: ProductRecord, forCustomerId: string, forWarehouseId: string) => {
      if (activeDimensions.length === 0) return;
      try {
        const ownerRequests: Array<[DimensionOwnerType, string]> = [
          ["product", product.id],
          ["product_category", product.category_code],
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
    if (isNew) {
      const inherited = customer?.fulfilment_method_id
        ? fulfilmentMethods.find(
            (method) => method.id === customer.fulfilment_method_id,
          )
        : undefined;
      if (inherited) {
        setFulfilmentMethodId(inherited.id);
      } else if (companyDefaultMethod) {
        setFulfilmentMethodId(companyDefaultMethod.id);
      }
    }
    void loadDefaultAddress(customerIdToUse);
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

  // Issue 63: copy a line through the shared behaviour — the duplicate lands
  // straight after the original, carries every value (product, quantities,
  // price, dimensions, override reason) and takes a fresh line key with no
  // server id, so saving writes it as a new line beside the original. From
  // there it is an ordinary draft: the same assessment, permissions and
  // unsaved-changes flag as a line typed by hand. Server-side counters
  // (fulfilment status, allocated/fulfilled/invoiced/closed) belong to the
  // original row only, so the copy starts clear like blankLine().
  const copyLine = (index: number) => {
    const source = lines[index];
    setLines((current) =>
      duplicateLineAt(current, index, (line) => ({
        ...line,
        key: nextLineKey(),
        id: null,
        fulfilmentStatus: "unfulfilled",
        quantityAllocated: "0",
        quantityFulfilled: "0",
        quantityInvoiced: "0",
        quantityClosed: "0",
        dimensions: { ...line.dimensions },
        dimensionsInitial: { ...line.dimensionsInitial },
      })),
    );
    // Copying carried values marks the form unsaved exactly as typing them
    // would; copying a blank line mirrors Add line and leaves it clean.
    if (
      source &&
      (source.productId ||
        source.quantity.trim() ||
        source.unitPrice.trim())
    ) {
      setIsDirty(true);
    }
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
          title={t("common.sales-order", "Sales order")}
          subtitle={t("sales.loading-sales-order", "Loading sales order")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("sales.sales-orders", "Sales orders"), to: "/sales/sales-orders" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("sales.loading-sales-order", "Loading sales order")}</strong>
          {t("sales.reading-the-order", "Reading the order.")}
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title={t("common.sales-order", "Sales order")}
          subtitle={t("sales.the-sales-order-could-not-be-loaded", "The sales order could not be loaded")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("sales.sales-orders", "Sales orders"), to: "/sales/sales-orders" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="so-load-error-title">
          <PanelHead title={t("common.sales-order", "Sales order")} id="so-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                detailQuery.error,
                t("common.the-sales-order-could-not-be-loaded", "The sales order could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/sales-orders">
                {t("sales.back-to-sales-orders", "Back to sales orders")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? t("sales.new-sales-order", "New sales order");
  const subtitleParts = [
    t("common.sales-order", "Sales order"),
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
        ? t("common.loading-2", "Loading…")
        : "";
  const deliveryAddressDisplay = defaultPending
    ? t("common.loading-2", "Loading…")
    : (savedAddress?.name ??
      (Object.values(delivery).some((value) => value.trim())
        ? t("sales.one-off-address", "One-off address")
        : ""));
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
      auditEntries.push({ label: t("common.closed", "Closed"), when: detail.closed_at, actor: detail.closed_by });
    }
    if (detail.cancelled_at) {
      auditEntries.push({
        label: t("common.cancelled", "Cancelled"),
        when: detail.cancelled_at,
        actor: detail.cancelled_by,
      });
    }
    if (detail.acknowledged_at) {
      auditEntries.push({
        label: t("sales.acknowledged", "Acknowledged"),
        when: detail.acknowledged_at,
        actor: detail.acknowledged_by,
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
          { label: t("common.sales", "Sales") },
          { label: t("sales.sales-orders", "Sales orders"), to: "/sales/sales-orders" },
          { label: detail?.document_number ?? t("sales.new-so", "New SO") },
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
              {t("common.back", "Back")}
            </Link>
            {!isNew && detail && canCreate ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCopy()}
              >
                {busyAction === "COPY" ? t("sales.action-copying", "Copying…") : t("common.action-copy", "Copy")}
              </Button>
            ) : null}
            {showAcknowledgementPdf ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleAcknowledgementPdf()}
              >
                {busyAction === "ACK_PDF"
                  ? t("common.action-generating", "Generating…")
                  : t("sales.acknowledgement-pdf", "Acknowledgement PDF")}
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
                {t("sales.close-short", "Close short")}
              </Button>
            ) : null}
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSave()}
              >
                {busyAction === "SAVE" ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : null}
            {showEnter ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleEnter()}
              >
                {busyAction === "ENTER" ? t("sales.action-entering", "Entering…") : t("sales.action-enter", "Enter")}
              </Button>
            ) : null}
            {showPlan ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handlePlan()}
              >
                {busyAction === "PLAN" ? t("sales.action-planning", "Planning…") : t("sales.action-plan", "Plan")}
              </Button>
            ) : null}
            {showAcknowledge ? (
              <Button
                type="button"
                variant="primary"
                disabled={!ackEnabled}
                onClick={() => void handleAcknowledgeClick()}
              >
                {busyAction === "ACK" ? t("common.action-working", "Working…") : t("sales.action-acknowledge", "Acknowledge")}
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
              "sales.use-plan-and-switch-to-planned-to",
              "Use PLAN and switch to Planned to save incomplete work.",
            )}</p>
          ) : null}
        </div>
      ) : null}

      <WorkflowStrip steps={workflowSteps} label={t("sales.sales-order-workflow", "Sales order workflow")} />

      <div className="document-layout">
        <div className="stack">
          <section className="form-section" aria-labelledby="so-header-title">
            <div className="form-section-head">
              <span className="ordinal">01</span>
              <h2 id="so-header-title">{t("sales.order-header", "Order header")}</h2>
              <span className="panel-meta">
                {detail?.warehouse_code ?? t("common.gbp", "GBP")}
              </span>
            </div>
            <div className="form-grid">
              <LookupField
                id="so-customer"
                label={t("common.customer", "Customer")}
                required={status === 20 || (isNew && intendedStatus === 20)}
                value={customerDisplay}
                placeholder={t("common.select-customer", "Select customer")}
                disabled={!editable}
                hint={
                  customerOnHold
                    ? t(
                      "sales.on-hold-credit-hold-blocks-strict-entry",
                      "On hold credit hold blocks strict entry and acknowledgment · Active customers only · Picked, never typed",
                    )
                    : t(
                      "sales.active-customers-only-picked-never-typed",
                      "Active customers only · Picked, never typed",
                    )
                }
                onBrowse={() => setCustomerPickerOpen(true)}
                onClear={
                  editable
                    ? () => {
                        setCustomerId("");
                        settleDelivery(EMPTY_DELIVERY, null);
                        setIsDirty(true);
                      }
                    : undefined
                }
              />
              <div className="field--full">
                <LookupField
                  id="so-fulfilment-method"
                  label={t("common.fulfilment-method", "Fulfilment method")}
                  required
                  value={
                    methodName ||
                    (fulfilmentMethodsQuery.isPending ||
                    companyDefaultMethodQuery.isPending
                      ? "Loading…"
                      : "")
                  }
                  placeholder={t("sales.choose-a-fulfilment-method-2", "Choose a fulfilment method")}
                  disabled={!editable || methodLocked}
                  hint={t(
                    "sales.required-inherited-from-the-customer-else-the",
                    "Required · Inherited from the customer, else the company default.",
                  )}
                  error={
                    saveAttempted && !resolvedFulfilmentMethodId
                      ? t("sales.choose-a-fulfilment-method", "Choose a fulfilment method.")
                      : undefined
                  }
                  onBrowse={() => setFulfilmentMethodPickerOpen(true)}
                  browseLabel={t("sales.browse-fulfilment-methods", "Browse fulfilment methods")}
                  testId="so-fulfilment-method"
                />
                <p
                  className="field-hint"
                  data-testid="so-fulfilment-method-summary"
                >
                  {methodSummary ||
                    (resolvedFulfilmentMethodId ? t("sales.loading-settings", "Loading settings…") : "")}
                </p>
              </div>
              <Field
                label={t("common.warehouse", "Warehouse")}
                htmlFor="so-warehouse"
                required={status === 20 || (isNew && intendedStatus === 20)}
              >
                <Select
                  id="so-warehouse"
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
              <Field label={t("common.order-date", "Order date")} htmlFor="so-order-date" required>
                <Input
                  id="so-order-date"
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
                label={t("sales.required-date", "Required date")}
                htmlFor="so-required-date"
                required={status === 20 || (isNew && intendedStatus === 20)}
                hint={leadtimeHint}
              >
                <Input
                  id="so-required-date"
                  type="date"
                  aria-label={t("sales.required-date", "Required date")}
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
                label={t("common.due-date", "Due date")}
                htmlFor="so-due-date"
                hint={t(
                  "sales.from-payment-terms-set-by-the-server",
                  "From payment terms · Set by the server on save",
                )}
              >
                <Input
                  id="so-due-date"
                  aria-label={t("common.due-date", "Due date")}
                  readOnly
                  disabled
                  value={detail?.due_date ?? ""}
                  placeholder="—"
                />
              </Field>
              <Field label={t("common.terms", "Terms")} htmlFor="so-terms">
                <Select
                  id="so-terms"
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
              <LookupField
                id="so-price-list"
                label={t("sales.price-list", "Price list")}
                value={priceListDisplay}
                placeholder={t("sales.group-default-retail", "Group default / retail")}
                disabled={!editable}
                hint={t(
                  "sales.optional-order-header-override-of-the-group",
                  "Optional · Order-header override of the group default list.",
                )}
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
              <Field label={t("common.reference", "Reference")} htmlFor="so-reference">
                <Input
                  id="so-reference"
                  aria-label={t("common.reference", "Reference")}
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={reference}
                  placeholder={t("sales.e-g-customer-po-ref", "e.g. Customer PO ref")}
                  onChange={(event) => {
                    setReference(event.target.value);
                    setIsDirty(true);
                  }}
                />
              </Field>
              {isNew ? (
                <Field label={t("common.status", "Status")} htmlFor="so-status-toggle">
                  <SegmentedControl
                    label={t("sales.sales-order-status", "Sales order status")}
                    options={[
                      { value: "10", label: t("sales.planned", "Planned") },
                      { value: "20", label: t("sales.entered", "Entered") },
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
                {t(
                  "sales.the-customers-default-delivery-address-is-filled",
                  "The customer’s default delivery address is filled in. Pick another saved address, or type over it for this order only.",
                )}
              </p>
            </div>
            <div className="form-grid">
              <LookupField
                id="so-delivery-address"
                label={t("sales.delivery-address", "Delivery address")}
                className="field--full"
                value={deliveryAddressDisplay}
                placeholder={
                  customerId ? t("sales.select-a-saved-address", "Select a saved address") : t("sales.select-a-customer-first", "Select a customer first")
                }
                disabled={!editable || !customerId}
                error={deliveryError ?? undefined}
                onBrowse={() => setDeliveryPickerOpen(true)}
                browseLabel={t("sales.browse-delivery-addresses", "Browse delivery addresses")}
                testId="so-delivery-address"
              />
              <Field label={t("sales.delivery-line-1", "Delivery line 1")} htmlFor="so-delivery-line1">
                <Input
                  id="so-delivery-line1"
                  aria-label={t("sales.delivery-address-line-1", "Delivery address line 1")}
                  autoComplete="off"
                  maxLength={200}
                  disabled={!editable}
                  value={delivery.line1}
                  onChange={(event) => updateDelivery({ line1: event.target.value })}
                />
              </Field>
              <Field label={t("sales.delivery-line-2", "Delivery line 2")} htmlFor="so-delivery-line2">
                <Input
                  id="so-delivery-line2"
                  aria-label={t("sales.delivery-address-line-2", "Delivery address line 2")}
                  autoComplete="off"
                  maxLength={200}
                  disabled={!editable}
                  value={delivery.line2}
                  onChange={(event) => updateDelivery({ line2: event.target.value })}
                />
              </Field>
              <Field label={t("sales.delivery-city", "Delivery city")} htmlFor="so-delivery-city">
                <Input
                  id="so-delivery-city"
                  aria-label={t("sales.delivery-city", "Delivery city")}
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={delivery.city}
                  onChange={(event) => updateDelivery({ city: event.target.value })}
                />
              </Field>
              <Field label={t("sales.delivery-county", "Delivery county")} htmlFor="so-delivery-county">
                <Input
                  id="so-delivery-county"
                  aria-label={t("sales.delivery-county", "Delivery county")}
                  autoComplete="off"
                  maxLength={100}
                  disabled={!editable}
                  value={delivery.county}
                  onChange={(event) => updateDelivery({ county: event.target.value })}
                />
              </Field>
              <Field label={t("sales.delivery-postcode", "Delivery postcode")} htmlFor="so-delivery-postcode">
                <Input
                  id="so-delivery-postcode"
                  aria-label={t("sales.delivery-postcode", "Delivery postcode")}
                  autoComplete="off"
                  maxLength={20}
                  disabled={!editable}
                  value={delivery.postcode}
                  onChange={(event) => updateDelivery({ postcode: event.target.value })}
                />
              </Field>
              <Field label={t("sales.delivery-country", "Delivery country")} htmlFor="so-delivery-country">
                <Input
                  id="so-delivery-country"
                  aria-label={t("sales.delivery-country-code", "Delivery country code")}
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
              title={t("sales.order-lines", "Order lines")}
              id="so-lines-title"
              meta={t(
                "sales.value-lines",
                "{value} lines",
                { value: String(assessment.pickedCount).padStart(2, "0") },
              )}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table order-lines-table so-lines-table">
                <caption className="sr-only">
                  {t(
                    "sales.sales-order-lines-with-sku-description-type",
                    "Sales order lines with SKU, description, type, quantity, unit price, discount, line total, VAT and fulfilment state.",
                  )}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className={editable ? "col-sku" : "col-sku-text"}>{t("common.sku", "SKU")}</th>
                    <th scope="col" className="col-desc">{t("common.description", "Description")}</th>
                    <th scope="col" className="col-type">{t("common.type", "Type")}</th>
                    <th scope="col" className="num col-qty">{t("common.qty", "Qty")}</th>
                    <th scope="col" className="col-uom">{t("common.uom", "UOM")}</th>
                    <th scope="col" className="num col-unit">{t("common.unit-price", "Unit price")}</th>
                    <th scope="col" className="num col-disc">{t("common.disc", "Disc %")}</th>
                    <th scope="col" className="num col-total">{t("common.line-total", "Line total")}</th>
                    <th scope="col" className="col-vat">{t("common.vat", "VAT")}</th>
                    <th scope="col" className="col-fulfilment">{t("sales.fulfilment", "Fulfilment")}</th>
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
                    const dimensionSetCount = countSetDimensions(
                      line.dimensions,
                    );
                    const dimensionSummary =
                      dimensionSetCount === 0
                        ? t("sales.no-dimensions-set", "No dimensions set")
                        : tn("sales.count-dimensions-set", dimensionSetCount, { one: "{count} dimension set", other: "{count} dimensions set" });
                    const effectivePrice = effectiveUnitPrice(line);
                    return (
                      <tr key={line.key} className={qtyError ? "is-invalid" : undefined}>
                        <td className="col-sku">
                          {editable ? (
                            <div className="lookup-control">
                              <Input
                                id={`so-line-${index}-sku`}
                                aria-label={t("sales.sku-for-line-index", "SKU for line {index}", { index: index + 1 })}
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
                              {codeLabel(typeCode)}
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
                                aria-label={t("sales.unit-price-for-line-index", "Unit price for line {index}", { index: index + 1 })}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={line.unitPrice}
                                autoComplete="off"
                                placeholder={t("sales.resolve", "Resolve")}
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
                                    ? ` · ${t(
                                      "sales.min-qty-matched-min-qty",
                                      "Min qty {matchedMinQty}",
                                      { matchedMinQty: preview.matched_min_qty },
                                    )}`
                                    : ""}
                                </p>
                              ) : previewError ? (
                                <p className="cell-sub">
                                  {t("sales.price-resolves-on-save", "Price resolves on save")}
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
                              aria-label={t(
                                "sales.discount-percent-for-line-index",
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
                            {lineFulfilmentLabel(line.fulfilmentStatus)}
                          </span>
                        </td>
                        {activeDimensions.length > 0 ? (
                          <td className="col-dimensions">
                            <div className="dimension-cell">
                              <Button
                                type="button"
                                size="sm"
                                disabled={!editable}
                                data-testid={`so-line-${index}-dimensions-button`}
                                aria-label={t(
                                  "sales.dimensions-for-line-index-line",
                                  "Dimensions for line {index}: {line}",
                                  { index: index + 1, line: dimensionSummary },
                                )}
                                onClick={() => openDimensionModal(index)}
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
                                    data-testid={`so-line-${index}-dimension-chip-${dimension.code}`}
                                  >
                                    {dimension.code}={selectedValue.code}
                                  </span>
                                ) : null;
                              })}
                              {deviated && dimError ? (
                                <p className="field-error">
                                  {t("sales.override-needs-a-reason", "Override needs a reason")}
                                </p>
                              ) : null}
                              {!canOverrideDimension && editable ? (
                                <p className="cell-sub">
                                  {t(
                                    "sales.defaults-read-only-override-needs-accounting-dimension",
                                    "Defaults read-only · Override needs accounting:dimension:override",
                                  )}
                                </p>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                        {editable ? (
                          <td className="col-remove">
                            <span className="row-actions">
                              <Button
                                type="button"
                                size="sm"
                                data-testid={`so-line-${index}-copy`}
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
                  {tx("sales.value-lines-all-prices-gbp", "{value} lines · All prices GBP", { value: <strong>
                    {String(assessment.pickedCount).padStart(2, "0")}
                  </strong> })}
                </p>
                {detail && (detail.status === 30 || detail.status >= 40) && detail.status !== 99 ? (
                  <p className="doc-summary-note" data-testid="so-acknowledged-note">
                    {t(
                      "sales.acknowledged-acknowledged-at-acknowledged-by",
                      "Acknowledged {acknowledgedAt} · {acknowledgedBy}",
                      { acknowledgedAt: detail.acknowledged_at ? formatTimestamp(detail.acknowledged_at) : "", acknowledgedBy: detail.acknowledged_by ?? "" },
                    )}
                  </p>
                ) : null}
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("common.subtotal", "Subtotal")}</dt>
                    <dd data-testid="so-subtotal">{formatMoneyGBP(shownSubtotal)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.vat", "VAT")}</dt>
                    <dd data-testid="so-vat">
                      {shownVat === null ? "—" : formatMoneyGBP(shownVat)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("common.charges-net", "Charges net")}</dt>
                    <dd data-testid="so-charges-net">
                      {formatMoneyGBP(shownChargesNet)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("sales.vat-on-charges", "VAT on charges")}</dt>
                    <dd data-testid="so-charges-vat">
                      {formatMoneyGBP(shownChargesVat)}
                    </dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("common.total", "Total")}</dt>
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
              requiredDate={detail.required_date}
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
                title={t("sales.invoicing", "Invoicing")}
                id="so-invoicing-title"
                meta={
                  detail.status >= 90
                    ? t("sales.closed-shipped-and-invoiced", "Closed — shipped and invoiced")
                    : t("sales.progress", "Progress")
                }
              />
              <PanelBody>
                <dl>
                  {detail.lines.map((line) => (
                    <div className="kv" key={line.id}>
                      <dt>
                        <span className="sku">{line.product_sku}</span> {t(
                          "sales.line-line-number-invoiced",
                          "Line {lineNumber} invoiced",
                          { lineNumber: line.line_number },
                        )}
                      </dt>
                      <dd data-testid={`so-invoiced-${line.id}`}>
                        {line.fulfilment_status === "invoiced" ||
                        compareDecimalStrings(
                          line.quantity_invoiced,
                          line.quantity,
                        ) >= 0 ? t(
                          "sales.quantity-invoiced-of-quantity-ordered-invoiced",
                          "{quantityInvoiced} of {quantity} ordered · Invoiced",
                          { quantityInvoiced: formatQuantity(line.quantity_invoiced), quantity: formatQuantity(line.quantity) },
                        ) : t(
                          "sales.quantity-invoiced-of-quantity-ordered",
                          "{quantityInvoiced} of {quantity} ordered",
                          { quantityInvoiced: formatQuantity(line.quantity_invoiced), quantity: formatQuantity(line.quantity) },
                        )}
                      </dd>
                    </div>
                  ))}
                  <div className="kv">
                    <dt>{t("sales.linked-invoices", "Linked invoices")}</dt>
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
                        : t("sales.none-yet", "— none yet")}
                    </dd>
                  </div>
                  {detail.status >= 90 ? (
                    <div className="kv">
                      <dt>{t("sales.operational-close", "Operational close")}</dt>
                      <dd data-testid="so-operational-close">
                        {t(
                          "sales.closed-90-shipped-and-invoiced-payment-is",
                          "Closed 90 — shipped and invoiced; payment is tracked on the invoices",
                        )}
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
                      {t("sales.create-invoice", "Create invoice")}
                    </Link>
                    <span className="cell-sub">
                      {t(
                        "sales.non-stock-lines-only-stock-lines-invoice",
                        "Non-stock lines only — stock lines invoice from their dispatched shipment",
                      )}
                    </span>
                  </div>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}
        </div>

        <aside className="rail" aria-label={t("sales.sales-order-rail", "Sales order rail")}>
          {editable ? (
            <Panel aria-labelledby="so-checks-title">
              <PanelHead title={t("sales.document-checks", "Document checks")} id="so-checks-title" meta={t("sales.live", "Live")} />
              <PanelBody>
                <ul className="checks-list">
                  {[
                    { label: t("common.customer", "Customer"), ok: assessment.customerOk },
                    { label: t("common.lines", "Lines"), ok: assessment.linesOk },
                    { label: t("sales.quantities", "Quantities"), ok: assessment.quantitiesOk },
                    { label: t("sales.required-date", "Required date"), ok: assessment.requiredDateOk },
                    { label: t("common.dimensions", "Dimensions"), ok: assessment.dimensionsOk },
                  ].map((check) => (
                    <li
                      key={check.label}
                      className={check.ok ? "check-ok" : "check-warn"}
                    >
                      <StatusDot tone={check.ok ? "bright" : "faint"} />
                      <span className="check-label">{check.label}</span>
                      <span className="check-value">
                        {check.ok ? t("sales.ok", "OK") : t("common.error", "Error")}
                      </span>
                    </li>
                  ))}
                </ul>
                {!assessment.strictOk && status === 20 ? (
                  <p className="checks-note">{t("sales.acknowledge-blocked-while-errors-exist", "Acknowledge blocked while errors exist")}</p>
                ) : null}
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="so-customer-card-title">
            <PanelHead title={t("common.customer", "Customer")} id="so-customer-card-title" meta={t("sales.partner", "Partner")} />
            <PanelBody>
              <p className="rail-name">
                {liveCustomerForDisplay?.name ?? detail?.customer_name ?? "—"}
              </p>
              {customerId ? (
                <p data-testid="so-customer-hold-indicator">
                  {customerOnHold ? (
                    <StatusPill tone="danger">{t("sales.on-hold", "On hold")}</StatusPill>
                  ) : (
                    <span className="cell-sub">{t("sales.not-on-hold", "Not on hold")}</span>
                  )}
                </p>
              ) : null}
              <dl>
                <div className="kv">
                  <dt>{t("sales.contact", "Contact")}</dt>
                  <dd>{liveCustomerForDisplay?.email ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.phone", "Phone")}</dt>
                  <dd>{liveCustomerForDisplay?.phone ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.terms", "Terms")}</dt>
                  <dd>{termLabel(paymentTermId || detail?.payment_term_id || null)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("sales.credit-limit", "Credit limit")}</dt>
                  <dd>
                    {liveCustomerForDisplay?.credit_limit
                      ? formatMoneyGBP(liveCustomerForDisplay.credit_limit)
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("sales.warn-only", "Warn only")}</dt>
                  <dd>{customerWarnOnly ? t("common.yes", "Yes") : t("common.no", "No")}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.location", "Location")}</dt>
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
                  {t("sales.view-customer", "View customer")}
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
                    {customerOnHold ? t("sales.action-unhold", "Unhold") : t("sales.action-hold", "Hold")}
                  </Button>
                </div>
              ) : null}
            </PanelBody>
          </Panel>

          {detail && detail.customer_id ? (
            <BillingAddressPanel
              order={detail}
              customer={
                liveCustomer?.id === detail.customer_id ? liveCustomer : null
              }
              canEdit={canEdit}
              // Unsaved edits stay: only the address and version change.
              onUpdated={(result) => applyResult(result, { resetDraft: false })}
            />
          ) : null}

          {detail && detail.status >= 30 && detail.status !== 99 ? (
            <Panel aria-labelledby="so-credit-title">
              <PanelHead title={t("sales.credit-outcome", "Credit outcome")} id="so-credit-title" meta={t("sales.at-ack", "At ACK")} />
              <PanelBody>
                <dl>
                  <div className="kv">
                    <dt>{t("sales.acknowledged", "Acknowledged")}</dt>
                    <dd>
                      {detail.acknowledged_at
                        ? `${formatTimestamp(detail.acknowledged_at)} · ${detail.acknowledged_by ?? ""}`
                        : "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("sales.exposure-at-ack", "Exposure at ACK")}</dt>
                    <dd data-testid="so-credit-exposure-at-ack">
                      {formatMoneyGBP(
                        ackOutcome?.credit_exposure ??
                          detail.credit_exposure_at_acknowledgement ??
                          "0",
                      )}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("sales.override-used", "Override used")}</dt>
                    <dd data-testid="so-credit-override-at-ack">
                      {ackOutcome
                        ? ackOutcome.credit_override_used
                          ? t("common.yes", "Yes")
                          : t("common.no", "No")
                        : detail.credit_override_reason
                          ? t("common.yes", "Yes")
                          : t("common.no", "No")}
                    </dd>
                  </div>
                </dl>
                {detail.credit_override_reason ? (
                  <p className="cell-sub">
                    {t(
                      "sales.reason-credit-override-reason-credit-override-by",
                      "Reason: {creditOverrideReason} · {creditOverrideBy}",
                      { creditOverrideReason: detail.credit_override_reason, creditOverrideBy: detail.credit_override_by ?? "" },
                    )}
                  </p>
                ) : null}
                {ackOutcome?.credit_warning ? (
                  <p className="cell-sub" data-testid="so-credit-warning-at-ack">
                    {ackOutcome.credit_warning}
                  </p>
                ) : null}
                {ackOutcome ? (
                  <p className="cell-sub" data-testid="so-allocation-at-ack">
                    {t(
                      "sales.allocation-allocation-requested-lines-requested-allocation-a",
                      "Allocation: {allocationRequestedLines} requested · {allocationAllocatedLines} allocated · {allocationShortfallLines} shortfall — see the allocations section below for detail.",
                      { allocationRequestedLines: ackOutcome.allocation_requested_lines, allocationAllocatedLines: ackOutcome.allocation_allocated_lines, allocationShortfallLines: ackOutcome.allocation_shortfall_lines },
                    )}
                  </p>
                ) : (
                  <p className="cell-sub">
                    {t(
                      "sales.allocation-counts-are-shown-in-the-acknowledgment",
                      "Allocation counts are shown in the acknowledgment result.",
                    )}
                  </p>
                )}
                <p className="cell-sub">
                  {t(
                    "sales.the-confirmation-is-recorded-with-actor-and",
                    "The confirmation is recorded with actor and time.",
                  )}
                </p>
              </PanelBody>
            </Panel>
          ) : null}

          <Panel aria-labelledby="so-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="so-audit-title" meta={t("common.events", "Events")} />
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
              recordType="sales_order"
              recordId={detail.id}
              canUpload={editable}
            />
          ) : null}
        </aside>
      </div>

      <EntityPicker
        open={customerPickerOpen}
        title={t("common.select-customer", "Select customer")}
        searchLabel={t("common.search-customers", "Search customers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "sales.active-customers-that-sales-orders-can-be-2",
          "Active customers that sales orders can be raised against. On-hold customers are flagged.",
        )}
        records={customers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={salesCustomerPickerColumns(termLabel)}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? t("common.the-customer-list-could-not-be-loaded", "The customer list could not be loaded.")
            : undefined
        }
        addedKeys={customerId ? [customerId] : []}
        emptyMessage={t("sales.no-active-customers", "No active customers")}
        onSelect={(row) => handleCustomerSelect(row.id)}
        onClose={() => setCustomerPickerOpen(false)}
      />

      <EntityPicker
        open={fulfilmentMethodPickerOpen}
        title={t("sales.select-fulfilment-method", "Select fulfilment method")}
        searchLabel={t("common.search-fulfilment-methods", "Search fulfilment methods")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "sales.active-fulfilment-methods-changing-it-here-affects",
          "Active fulfilment methods. Changing it here affects this order only.",
        )}
        records={fulfilmentMethods}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={[
          {
            key: "code",
            header: t("common.code", "Code"),
            render: (row: FulfilmentMethodOut) => (
              <span className="sku">{row.code}</span>
            ),
          },
          {
            key: "name",
            header: t("common.name", "Name"),
            render: (row: FulfilmentMethodOut) => row.name,
          },
          {
            key: "summary",
            header: t("common.settings", "Settings"),
            render: (row: FulfilmentMethodOut) => fulfilmentMethodSummary(row),
          },
        ]}
        loading={fulfilmentMethodsQuery.isPending}
        error={
          fulfilmentMethodsQuery.isError
            ? t(
              "common.the-fulfilment-methods-could-not-be-loaded",
              "The fulfilment methods could not be loaded.",
            )
            : undefined
        }
        addedKeys={
          resolvedFulfilmentMethodId ? [resolvedFulfilmentMethodId] : []
        }
        emptyMessage={t("sales.no-active-fulfilment-methods", "No active fulfilment methods")}
        onSelect={(row) => {
          methodTouchedRef.current = true;
          setFulfilmentMethodId(row.id);
          setIsDirty(true);
          setFulfilmentMethodPickerOpen(false);
        }}
        onClose={() => setFulfilmentMethodPickerOpen(false)}
      />

      <DeliveryAddressPicker
        open={deliveryPickerOpen}
        customerId={customerId}
        selectedId={savedAddress?.id ?? null}
        onSelect={handleDeliveryAddressSelect}
        onClose={() => setDeliveryPickerOpen(false)}
      />

      <EntityPicker
        open={priceListPickerOpen}
        title={t("sales.select-price-list", "Select price list")}
        searchLabel={t("sales.search-price-lists", "Search price lists")}
        searchPlaceholder={t("common.search-name", "Search name")}
        caption={t(
          "sales.active-price-lists-that-can-headline-an",
          "Active price lists that can headline an order.",
        )}
        records={priceLists}
        getKey={(row) => row.id}
        getSearchText={(row) => row.name}
        columns={[
          { key: "name", header: t("sales.price-list", "Price list"), render: (row) => row.name },
          {
            key: "status",
            header: t("common.status", "Status"),
            render: (row) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
          },
        ]}
        loading={priceListsQuery.isPending}
        error={
          priceListsQuery.isError
            ? t(
              "sales.the-price-list-catalogue-could-not-be",
              "The price list catalogue could not be loaded.",
            )
            : undefined
        }
        addedKeys={priceListId ? [priceListId] : []}
        emptyMessage={t("sales.no-price-lists", "No price lists")}
        onSelect={(row) => {
          setPriceListId(row.id);
          setIsDirty(true);
          setPriceListPickerOpen(false);
        }}
        onClose={() => setPriceListPickerOpen(false)}
      />

      <EntityPicker
        open={productPickerIndex !== null}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t(
          "sales.active-products-that-can-be-ordered-including",
          "Active products that can be ordered, including service and charge lines.",
        )}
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
            key: "type",
            header: t("common.type", "Type"),
            render: (row: ProductRecord) => row.type_code ?? "—",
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
              "sales.line-remove-index-product-sku-will-be-removed-this",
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
        idPrefix={`so-line-${dimensionsLineIndex ?? 0}`}
        lineNumber={(dimensionsLineIndex ?? 0) + 1}
        eyebrow={t(
          "sales.line-dimensions-line-index",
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
        disabled={!editable || !canOverrideDimension}
        onClose={() => setDimensionsLineIndex(null)}
        onConfirm={(next) => {
          if (dimensionsLineIndex !== null && modalDimensionLine) {
            if (
              dimensionValuesDiffer(modalDimensionLine.dimensions, next) ||
              modalDimensionReason !== modalDimensionLine.dimensionReason
            ) {
              updateLine(dimensionsLineIndex, {
                dimensions: { ...next },
                dimensionReason: modalDimensionReason,
              });
            }
          }
          setDimensionsLineIndex(null);
        }}
        confirmTestId="so-line-dimensions-confirm"
      >
        {(draft) => {
          // DIM-06: changing a resolved value needs a reason. The reason
          // follows the modal draft, so it appears as soon as the draft
          // departs from the resolved defaults and Cancel discards both.
          if (
            !modalDimensionLine ||
            !dimensionValuesDiffer(
              modalDimensionLine.dimensionsInitial,
              draft,
            )
          ) {
            return null;
          }
          // not a label: a component id, kept stable for the spec locators
          const reasonId = `so-line-${dimensionsLineIndex ?? 0}-dimension-reason`;
          const reasonMissing = modalDimensionReason.trim() === "";
          return (
            <Field
              label={t(
                "sales.dimension-override-reason-for-line-index",
                "Dimension override reason for line {index}",
                { index: (dimensionsLineIndex ?? 0) + 1 },
              )}
              htmlFor={reasonId}
              hint={
                reasonMissing
                  ? t("sales.override-needs-a-reason", "Override needs a reason")
                  : undefined
              }
            >
              <Input
                id={reasonId}
                aria-label={t(
                  "sales.dimension-override-reason-for-line-index",
                  "Dimension override reason for line {index}",
                  { index: (dimensionsLineIndex ?? 0) + 1 },
                )}
                autoComplete="off"
                maxLength={500}
                placeholder={t("sales.override-reason", "Override reason")}
                value={modalDimensionReason}
                aria-invalid={reasonMissing ? true : undefined}
                onChange={(event) =>
                  setModalDimensionReason(event.target.value)
                }
              />
            </Field>
          );
        }}
      </DimensionLineModal>

      {detail ? (
        <ReasonDialog
          open={closeOpen}
          title={t("sales.close-short", "Close short")}
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note={t(
            "sales.the-open-quantity-is-closed-short-and",
            "The open quantity is closed short and cannot be fulfilled again. The order moves to closed.",
          )}
          confirmLabel={t("sales.close-short", "Close short")}
          busyLabel={t("sales.action-closing", "Closing…")}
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
          title={t("sales.cancel-sales-order", "Cancel sales order")}
          subject={`${detail.document_number} · ${statusLabel(detail.status)}`}
          note={t(
            "sales.the-order-becomes-cancelled-and-cannot-be",
            "The order becomes cancelled and cannot be edited. Active allocations are released.",
          )}
          confirmLabel={t("sales.cancel-order", "Cancel order")}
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

      {customerId ? (
        <ReasonDialog
          open={holdOpen}
          title={customerOnHold ? t("sales.release-credit-hold", "Release credit hold") : t("sales.place-on-credit-hold", "Place on credit hold")}
          subject={customerDisplay || undefined}
          note={
            customerOnHold
              ? t(
                "sales.releasing-the-hold-allows-new-strict-orders",
                "Releasing the hold allows new strict orders and acknowledgments for this customer.",
              )
              : t(
                "sales.a-hold-blocks-new-strict-orders-and",
                "A hold blocks new strict orders and acknowledgments for this customer. History is unchanged.",
              )
          }
          confirmLabel={customerOnHold ? t("sales.action-unhold", "Unhold") : t("sales.action-hold", "Hold")}
          busyLabel={t("common.action-saving", "Saving…")}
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
