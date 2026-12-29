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
import { decimalEquals, formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { accountingSettingsQueryOptions } from "@/features/ledger/queries";
import {
  locationsQueryOptions,
  productsQueryOptions,
  productWarehousesQueryOptions,
  uomsQueryOptions,
} from "@/features/master-data/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import { isStockTypeCode, statusLabel, statusTone } from "./constants";
import {
  MANUAL_DISCREPANCY_OPTIONS,
  RECEIVABLE_PO_STATUSES,
} from "./receiving-constants";
import type { GoodsReceiptLineRequest, ManualDiscrepancyType } from "./receiving-api";
import { createGoodsReceiptAndInvalidate } from "./receiving-queries";
import {
  exceedsTolerance,
  expectedReceiptUnitCost,
  hasOpenQuantity,
  hasPriceVariance,
  openQuantity,
  toleranceHeadroom,
  type OverReceiptTolerance,
} from "./receiving-schemas";
import { hasTooManyDecimalPlaces, isPositiveQuantity, isValidUnitCost } from "./schemas";
import {
  purchaseOrderQueryOptions,
  purchaseOrdersQueryOptions,
} from "./queries";
import type { PurchaseOrderLineOut } from "./api";

export interface GoodsReceiptEntryPageProps {
  /** Preset PO from the PO detail screen (`?purchaseOrderId=`). */
  presetPurchaseOrderId?: string;
  canCreate: boolean;
}

interface DraftLine {
  poLineId: string;
  lineNumber: number;
  productId: string;
  sku: string;
  description: string;
  productTypeCode: string;
  uomCode: string;
  ordered: string;
  received: string;
  closed: string;
  open: string;
  quantity: string;
  locationId: string;
  unitCost: string;
  lotNumber: string;
  serialNumber: string;
  expiryDate: string;
  discrepancyType: string;
  discrepancyNotes: string;
  evidenceReference: string;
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
    ordered: line.quantity,
    received: line.quantity_received,
    closed: line.quantity_closed,
    open: openQuantity(line),
    quantity: "",
    locationId: "",
    unitCost: "",
    lotNumber: "",
    serialNumber: "",
    expiryDate: "",
    discrepancyType: "",
    discrepancyNotes: "",
    evidenceReference: "",
  };
}

interface ReceiptCheck {
  label: string;
  value: string;
  ok: boolean;
}

/**
 * GRN entry (feature 10, transactional-document pattern): pick a
 * Confirmed/Partially Received PO, receive against its open lines only,
 * post on entry. Stock lines carry a location (prefilled from the
 * product/warehouse default where known) plus conditional lot/serial/
 * expiry fields for tracked products; service/charge lines record
 * quantity only. Over-tolerance quantities and different-from-PO costs
 * still post — the server raises discrepancies, shown on the GRN detail.
 */
export function GoodsReceiptEntryPage({
  presetPurchaseOrderId,
  canCreate,
}: GoodsReceiptEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [purchaseOrderId, setPurchaseOrderId] = useState(presetPurchaseOrderId ?? "");
  const [receiptDate, setReceiptDate] = useState(() => todayISODate());
  const [reference, setReference] = useState("");
  const [drafts, setDrafts] = useState<DraftLine[]>([]);
  const [touchedLocations, setTouchedLocations] = useState<Record<string, boolean>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const initializedRef = useRef<string | null>(null);

  // PO picker: Confirmed (30) and Partially Received (40) only (P2P-09).
  const confirmedQuery = useQuery(
    purchaseOrdersQueryOptions({ status: 30, pageSize: 100 }),
  );
  const partialQuery = useQuery(
    purchaseOrdersQueryOptions({ status: 40, pageSize: 100 }),
  );
  const receivablePos = useMemo(
    () => [
      ...(confirmedQuery.data?.data ?? []),
      ...(partialQuery.data?.data ?? []),
    ],
    [confirmedQuery.data?.data, partialQuery.data?.data],
  );

  const poQuery = useQuery(purchaseOrderQueryOptions(purchaseOrderId));
  const poDetail = poQuery.data?.data ?? null;
  const poWarehouseId = poDetail?.warehouse_id ?? null;

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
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
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locations = useMemo(
    () =>
      (locationsQuery.data?.data ?? []).filter(
        (row) =>
          row.is_active &&
          (!poWarehouseId || row.warehouse_id === poWarehouseId),
      ),
    [locationsQuery.data?.data, poWarehouseId],
  );

  // Company tolerance (Finance settings singleton). Display-only: users
  // without the settings permission simply do not see the headroom.
  const settingsQuery = useQuery({
    ...accountingSettingsQueryOptions(),
    retry: false,
  });
  const tolerance: OverReceiptTolerance = useMemo(
    () => ({
      percent: settingsQuery.data?.over_receipt_tolerance_percent ?? "0",
      quantity: settingsQuery.data?.over_receipt_tolerance_quantity ?? "0",
    }),
    [settingsQuery.data],
  );

  // Build one draft per OPEN PO line whenever a new PO detail loads.
  useEffect(() => {
    if (!poDetail) {
      return;
    }
    if (initializedRef.current === poDetail.id) {
      return;
    }
    initializedRef.current = poDetail.id;
    setDrafts(
      poDetail.lines
        .filter(hasOpenQuantity)
        .map(draftFromPoLine),
    );
    setTouchedLocations({});
    setFormError(null);
  }, [poDetail]);

  // Default locations from product/warehouse links (P2I-39), one query
  // per distinct stock product on the selected PO.
  const stockProductIds = useMemo(() => {
    const ids = new Set<string>();
    for (const draft of drafts) {
      if (isStockTypeCode(draft.productTypeCode)) {
        ids.add(draft.productId);
      }
    }
    return [...ids];
  }, [drafts]);

  const defaultLocationQueries = useQueries({
    queries: stockProductIds.map((productId) =>
      productWarehousesQueryOptions({
        productId,
        warehouseId: poWarehouseId ?? undefined,
        pageSize: 100,
      }),
    ),
  });

  const defaultLocationByProduct = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    stockProductIds.forEach((productId, index) => {
      const row = defaultLocationQueries[index]?.data?.data?.find(
        (entry) => entry.default_location_id,
      );
      if (row?.default_location_id) {
        map.set(productId, {
          id: row.default_location_id,
          label: row.default_location_name
            ? `${row.default_location_code ?? ""} · ${row.default_location_name}`
            : (row.default_location_code ?? row.default_location_id),
        });
      }
    });
    return map;
  }, [defaultLocationQueries, stockProductIds]);

  // Effective location: the user's choice, else the untouched default
  // from the product/warehouse link (derived during render, no effect).
  const effectiveLocationId = (draft: DraftLine): string =>
    draft.locationId ||
    (!touchedLocations[draft.poLineId]
      ? (defaultLocationByProduct.get(draft.productId)?.id ?? "")
      : "");

  const updateDraft = (index: number, patch: Partial<DraftLine>) => {
    setDrafts((current) =>
      current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)),
    );
  };

  const isEntered = (draft: DraftLine) => draft.quantity.trim() !== "";

  const lineChecks = (draft: DraftLine) => {
    const product = productById.get(draft.productId);
    const stock = isStockTypeCode(draft.productTypeCode);
    const quantityOk =
      isPositiveQuantity(draft.quantity) &&
      !hasTooManyDecimalPlaces(draft.quantity, precisionForUom(draft.uomCode));
    let locationOk = true;
    let lotOk = true;
    if (stock && isEntered(draft)) {
      locationOk = effectiveLocationId(draft) !== "";
      if (product?.serial_tracked) {
        lotOk =
          quantityOk &&
          decimalEquals(draft.quantity.trim(), "1") &&
          draft.serialNumber.trim() !== "";
      } else if (product?.lot_tracked) {
        lotOk =
          draft.lotNumber.trim() !== "" &&
          (!product.expiry_tracked || draft.expiryDate !== "");
      }
    }
    const costOk =
      draft.unitCost.trim() === "" || isValidUnitCost(draft.unitCost);
    const discrepancyOk =
      draft.discrepancyType === "" || draft.discrepancyNotes.trim() !== "";
    return { quantityOk, locationOk, lotOk, costOk, discrepancyOk };
  };

  const enteredDrafts = drafts.filter(isEntered);
  const checks: ReceiptCheck[] = [
    {
      label: t("common.permission", "Permission"),
      value: canCreate ? t("common.create", "Create") : t("common.denied", "Denied"),
      ok: canCreate,
    },
    {
      label: t("common.purchase-order", "Purchase order"),
      value: poDetail
        ? RECEIVABLE_PO_STATUSES.includes(poDetail.status)
          ? statusLabel(poDetail.status)
          : t("purchasing.not-receivable", "Not receivable")
        : purchaseOrderId
          ? t("common.loading", "Loading")
          : t("common.not-set", "Not set"),
      ok: Boolean(poDetail) && RECEIVABLE_PO_STATUSES.includes(poDetail?.status ?? 0),
    },
    {
      label: t("purchasing.lines-to-receive", "Lines to receive"),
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
    {
      label: t("purchasing.lot-data", "Lot data"),
      value: enteredDrafts.every((draft) => lineChecks(draft).lotOk)
        ? t("common.set", "Set")
        : t("purchasing.missing", "Missing"),
      ok: enteredDrafts.every((draft) => lineChecks(draft).lotOk),
    },
    {
      label: t("purchasing.discrepancy-notes", "Discrepancy notes"),
      value: enteredDrafts.every((draft) => lineChecks(draft).discrepancyOk)
        ? t("common.set", "Set")
        : t("common.required", "Required"),
      ok: enteredDrafts.every((draft) => lineChecks(draft).discrepancyOk),
    },
    {
      label: t("purchasing.unit-costs", "Unit costs"),
      value: enteredDrafts.every((draft) => lineChecks(draft).costOk)
        ? t("purchasing.valid", "Valid")
        : t("purchasing.invalid", "Invalid"),
      ok: enteredDrafts.every((draft) => lineChecks(draft).costOk),
    },
  ];
  const canPost = checks.every((check) => check.ok) && !posting;

  const showLotColumn = drafts.some(
    (draft) => productById.get(draft.productId)?.lot_tracked,
  );
  const showSerialColumn = drafts.some(
    (draft) => productById.get(draft.productId)?.serial_tracked,
  );
  const showExpiryColumn = drafts.some(
    (draft) => productById.get(draft.productId)?.expiry_tracked,
  );

  const buildPayload = (): GoodsReceiptLineRequest[] =>
    enteredDrafts.map((draft) => {
      const stock = isStockTypeCode(draft.productTypeCode);
      const product = productById.get(draft.productId);
      const line: GoodsReceiptLineRequest = {
        purchase_order_line_id: draft.poLineId,
        quantity: draft.quantity.trim(),
      };
      if (stock) {
        const locationId = effectiveLocationId(draft);
        if (locationId) {
          line.location_id = locationId;
        }
        if (product?.serial_tracked && draft.serialNumber.trim()) {
          line.serial_number = draft.serialNumber.trim();
        } else if (product?.lot_tracked && draft.lotNumber.trim()) {
          line.lot_number = draft.lotNumber.trim();
          if (draft.expiryDate) {
            line.expiry_date = draft.expiryDate;
          }
        } else if (draft.expiryDate && product?.expiry_tracked) {
          line.expiry_date = draft.expiryDate;
        }
      }
      if (draft.unitCost.trim()) {
        line.unit_cost = draft.unitCost.trim();
      }
      if (draft.discrepancyType) {
        line.discrepancy_type = draft.discrepancyType as ManualDiscrepancyType;
        line.discrepancy_notes = draft.discrepancyNotes.trim();
        if (draft.evidenceReference.trim()) {
          line.evidence_reference = draft.evidenceReference.trim();
        }
      }
      return line;
    });

  const handlePost = async () => {
    if (!canPost || !poDetail) {
      return;
    }
    setFormError(null);
    setPosting(true);
    try {
      const created = await createGoodsReceiptAndInvalidate(queryClient, {
        purchase_order_id: poDetail.id,
        ...(receiptDate ? { receipt_date: receiptDate } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        lines: buildPayload(),
      });
      const raised = created.data.discrepancies.length;
      showToast(
        raised > 0
          ? t(
            "purchasing.goods-receipt-posted-raised-discrepancies-raised",
            "Goods receipt posted. {raised} discrepancies raised.",
            { raised },
          )
          : t("purchasing.goods-receipt-posted", "Goods receipt posted."),
      );
      void navigate({
        to: "/purchasing/goods-receipts/$goodsReceiptId",
        params: { goodsReceiptId: created.data.id },
      });
    } catch (error) {
      setFormError(
        apiErrorMessage(error, t("purchasing.the-goods-receipt-could-not-be-posted", "The goods receipt could not be posted.")),
      );
    } finally {
      setPosting(false);
    }
  };

  const poNotReceivable =
    poDetail !== null && !RECEIVABLE_PO_STATUSES.includes(poDetail.status);

  return (
    <>
      <PageHeader
        documentRail
        title={t("purchasing.new-goods-receipt", "New goods receipt")}
        subtitle={t(
          "purchasing.posts-on-entry-stock-and-grni-commit",
          "Posts on entry · Stock and GRNI commit together",
        )}
        breadcrumbs={[
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.goods-receipts", "Goods receipts"), to: "/purchasing/goods-receipts" },
          { label: t("purchasing.new-receipt", "New receipt") },
        ]}
        actions={
          <Link className="btn" to="/purchasing/goods-receipts">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.purchasing-receipt-create-is-required-to-post",
            "purchasing:receipt:create is required to post a goods receipt.",
          )}
        </div>
      ) : null}
      {poNotReceivable ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.goods-can-only-be-received-against-a",
            "Goods can only be received against a confirmed or partly received purchase order. This order is {status}.",
            { status: poDetail ? statusLabel(poDetail.status) : "" },
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="grn-entry-meta-title">
        <PanelHead title={t("purchasing.receipt", "Receipt")} id="grn-entry-meta-title" meta={t("common.entry", "Entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="grn-po">
              {t("purchasing.purchase-order", "Purchase order *")}
            </label>
            <Select
              id="grn-po"
              aria-label={t("common.purchase-order", "Purchase order")}
              value={purchaseOrderId}
              onChange={(event) => {
                initializedRef.current = null;
                setDrafts([]);
                setTouchedLocations({});
                setPurchaseOrderId(event.target.value);
              }}
            >
              <option value="">
                {confirmedQuery.isPending || partialQuery.isPending
                  ? t("purchasing.loading-purchase-orders", "Loading purchase orders")
                  : t("purchasing.select-purchase-order", "Select purchase order")}
              </option>
              {purchaseOrderId &&
              !receivablePos.some((row) => row.id === purchaseOrderId) &&
              poDetail ? (
                <option value={poDetail.id}>
                  {poDetail.document_number} ·{" "}
                  {poDetail.supplier_name ?? poDetail.supplier_code ?? ""}
                </option>
              ) : null}
              {receivablePos.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"} ·{" "}
                  {po.warehouse_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="grn-receipt-date">
              {t("purchasing.receipt-date", "Receipt date")}
            </label>
            <Input
              id="grn-receipt-date"
              aria-label={t("purchasing.receipt-date", "Receipt date")}
              type="date"
              value={receiptDate}
              onChange={(event) => setReceiptDate(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="grn-reference">
              {t("common.reference", "Reference")}
            </label>
            <Input
              id="grn-reference"
              aria-label={t("common.reference", "Reference")}
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder={t("purchasing.e-g-delivery-note-8841", "e.g. Delivery note 8841")}
              onChange={(event) => setReference(event.target.value)}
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
          <p className="doc-summary-note" data-testid="grn-tolerance-hint">
            {settingsQuery.isPending
              ? t(
                "purchasing.over-receipt-tolerance-loading-company-settings",
                "Over-receipt tolerance: loading company settings…",
              )
              : settingsQuery.isError
                ? t(
                  "purchasing.over-receipt-tolerance-unavailable-without-settings-access",
                  "Over-receipt tolerance unavailable without settings access — receipts still post; discrepancies raise outside the configured tolerance.",
                )
                : t(
                  "purchasing.over-receipt-tolerance-percent-or-quantity-absolute",
                  "Over-receipt tolerance: {percent}% or {quantity} absolute, whichever is greater (company settings). Inside tolerance receives normally; outside posts and raises a quantity discrepancy.",
                  { percent: formatQuantity(tolerance.percent), quantity: formatQuantity(tolerance.quantity) },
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
          <Panel aria-labelledby="grn-entry-lines-title">
            <PanelHead
              title={t("purchasing.open-lines", "Open lines")}
              id="grn-entry-lines-title"
              meta={
                poDetail
                  ? t(
                    "purchasing.count-open-lines",
                    "{count} open lines",
                    { count: String(drafts.length).padStart(2, "0") },
                  )
                  : t("purchasing.no-order-selected", "No order selected")
              }
            />
            {poQuery.isPending && purchaseOrderId ? (
              <div className="empty-state">
                <strong>{t("purchasing.loading-purchase-order", "Loading purchase order")}</strong>
                {t("purchasing.reading-the-open-lines", "Reading the open lines.")}
              </div>
            ) : poQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    poQuery.error,
                    t(
                      "purchasing.the-purchase-order-could-not-be-loaded",
                      "The purchase order could not be loaded.",
                    ),
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void poQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : !poDetail ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-purchase-order-selected", "No purchase order selected")}</strong>
                {t(
                  "purchasing.select-a-confirmed-or-partly-received-order",
                  "Select a confirmed or partly received order to receive against its open lines.",
                )}
              </div>
            ) : drafts.length === 0 ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-open-lines", "No open lines")}</strong>
                {t(
                  "purchasing.every-line-on-this-order-is-received",
                  "Every line on this order is received or closed short.",
                )}
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table entry-lines-table">
                  <caption className="sr-only">
                    {t(
                      "purchasing.open-purchase-order-lines-with-ordered-received",
                      "Open purchase order lines with ordered, received, closed and open quantities, plus the quantity to receive now.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.sku", "SKU")}</th>
                      <th scope="col">{t("common.description", "Description")}</th>
                      <th scope="col" className="num">{t("common.ordered", "Ordered")}</th>
                      <th scope="col" className="num">{t("common.received", "Received")}</th>
                      <th scope="col" className="num">{t("common.closed", "Closed")}</th>
                      <th scope="col" className="num">{t("common.open", "Open")}</th>
                      <th scope="col" className="num">{t("purchasing.received-qty", "Received qty")}</th>
                      <th scope="col">{t("common.location", "Location")}</th>
                      {showLotColumn ? <th scope="col">{t("common.lot", "Lot")}</th> : null}
                      {showSerialColumn ? <th scope="col">{t("common.serial", "Serial")}</th> : null}
                      {showExpiryColumn ? <th scope="col">{t("common.expiry", "Expiry")}</th> : null}
                      <th scope="col" className="num">{t("common.unit-cost", "Unit cost")}</th>
                      <th scope="col">{t("purchasing.discrepancy", "Discrepancy")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drafts.map((draft, index) => {
                      const product = productById.get(draft.productId);
                      const stock = isStockTypeCode(draft.productTypeCode);
                      const line = poDetail.lines.find(
                        (row) => row.id === draft.poLineId,
                      );
                      const uomPrecision = precisionForUom(draft.uomCode);
                      const precisionExceeded =
                        isEntered(draft) &&
                        hasTooManyDecimalPlaces(draft.quantity, uomPrecision);
                      const qtyInvalid =
                        isEntered(draft) &&
                        (!isPositiveQuantity(draft.quantity) || precisionExceeded);
                      const costInvalid =
                        draft.unitCost.trim() !== "" &&
                        !isValidUnitCost(draft.unitCost);
                      const overTolerance =
                        line !== undefined &&
                        isEntered(draft) &&
                        !qtyInvalid &&
                        exceedsTolerance(line, draft.quantity, tolerance);
                      const priceVariance =
                        line !== undefined && hasPriceVariance(line, draft.unitCost);
                      const headroom = line
                        ? toleranceHeadroom(line, tolerance)
                        : "0";
                      const expectedCost = line
                        ? expectedReceiptUnitCost(line)
                        : null;
                      const defaultLocation = defaultLocationByProduct.get(
                        draft.productId,
                      );
                      const effectiveLocation = effectiveLocationId(draft);
                      return (
                        <tr key={draft.poLineId}>
                          <td className="col-sku">
                            <span className="sku">{draft.sku}</span>
                          </td>
                          <td className="desc">
                            {draft.description}
                            <span className="cell-sub">
                              {draft.uomCode}
                              {stock ? "" : ` · ${t("purchasing.no-stock-movement", "No stock movement")}`}
                            </span>
                          </td>
                          <td className="num">{formatQuantity(draft.ordered)}</td>
                          <td className="num">{formatQuantity(draft.received)}</td>
                          <td className="num">{formatQuantity(draft.closed)}</td>
                          <td className="num">{formatQuantity(draft.open)}</td>
                          <td className="num">
                            <Input
                              id={`grn-line-${index}-quantity`}
                              aria-label={t(
                                "purchasing.received-quantity-for-sku-line-line-number",
                                "Received quantity for {sku} (line {lineNumber})",
                                { sku: draft.sku, lineNumber: draft.lineNumber },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.quantity}
                              autoComplete="off"
                              placeholder="0"
                              aria-invalid={qtyInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(index, { quantity: event.target.value })
                              }
                            />
                            {precisionExceeded ? (
                              <p
                                className="field-error"
                                data-testid={`grn-quantity-precision-error-${index}`}
                              >
                                {t(
                                  "purchasing.quantity-for-uom-code-allows-uom-precision-decimal-places",
                                  "Quantity for {uomCode} allows {uomPrecision} decimal places",
                                  { uomCode: draft.uomCode, uomPrecision },
                                )}
                              </p>
                            ) : qtyInvalid ? (
                              <p className="field-error">{t("common.qty-must-be-0", "Qty must be > 0")}</p>
                            ) : isEntered(draft) ? (
                              <p className="field-hint">
                                {overTolerance
                                  ? t(
                                    "purchasing.over-tolerance-a-quantity-discrepancy-will-be",
                                    "Over tolerance — a quantity discrepancy will be raised",
                                  )
                                  : t(
                                    "purchasing.headroom-headroom-uom-code-before-a-discrepancy",
                                    "Headroom {headroom} {uomCode} before a discrepancy",
                                    { headroom: formatQuantity(headroom), uomCode: draft.uomCode },
                                  )}
                              </p>
                            ) : settingsQuery.isSuccess ? (
                              <p className="field-hint">
                                {t(
                                  "purchasing.headroom-headroom-uom-code",
                                  "Headroom {headroom} {uomCode}",
                                  { headroom: formatQuantity(headroom), uomCode: draft.uomCode },
                                )}
                              </p>
                            ) : null}
                            {product?.serial_tracked ? (
                              <p className="field-hint">
                                {t("purchasing.serial-tracked-receive-1-per-line", "Serial-tracked: receive 1 per line")}
                              </p>
                            ) : null}
                          </td>
                          <td>
                            {stock ? (
                              <Select
                                id={`grn-line-${index}-location`}
                                aria-label={t(
                                  "purchasing.location-for-sku-line-line-number",
                                  "Location for {sku} (line {lineNumber})",
                                  { sku: draft.sku, lineNumber: draft.lineNumber },
                                )}
                                value={effectiveLocation}
                                aria-invalid={
                                  isEntered(draft) && effectiveLocation === ""
                                    ? true
                                    : undefined
                                }
                                onChange={(event) => {
                                  setTouchedLocations((current) => ({
                                    ...current,
                                    [draft.poLineId]: true,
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
                                    {defaultLocation?.label ?? "—"}
                                  </option>
                                ) : null}
                                {locations.map((location) => (
                                  <option key={location.id} value={location.id}>
                                    {location.code}
                                    {location.name ? ` · ${location.name}` : ""}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              "—"
                            )}
                          </td>
                          {showLotColumn ? (
                            <td>
                              {product?.lot_tracked && !product.serial_tracked ? (
                                <Input
                                  id={`grn-line-${index}-lot-number`}
                                  aria-label={t(
                                    "purchasing.lot-number-for-sku-line-line-number",
                                    "Lot number for {sku} (line {lineNumber})",
                                    { sku: draft.sku, lineNumber: draft.lineNumber },
                                  )}
                                  value={draft.lotNumber}
                                  autoComplete="off"
                                  maxLength={100}
                                  placeholder={t("common.lot-number", "Lot number")}
                                  aria-invalid={
                                    isEntered(draft) &&
                                    draft.lotNumber.trim() === ""
                                      ? true
                                      : undefined
                                  }
                                  onChange={(event) =>
                                    updateDraft(index, {
                                      lotNumber: event.target.value,
                                    })
                                  }
                                />
                              ) : (
                                "—"
                              )}
                            </td>
                          ) : null}
                          {showSerialColumn ? (
                            <td>
                              {product?.serial_tracked ? (
                                <Input
                                  id={`grn-line-${index}-serial-number`}
                                  aria-label={t(
                                    "purchasing.serial-number-for-sku-line-line-number",
                                    "Serial number for {sku} (line {lineNumber})",
                                    { sku: draft.sku, lineNumber: draft.lineNumber },
                                  )}
                                  value={draft.serialNumber}
                                  autoComplete="off"
                                  maxLength={100}
                                  placeholder={t("common.serial-number", "Serial number")}
                                  aria-invalid={
                                    isEntered(draft) &&
                                    draft.serialNumber.trim() === ""
                                      ? true
                                      : undefined
                                  }
                                  onChange={(event) =>
                                    updateDraft(index, {
                                      serialNumber: event.target.value,
                                    })
                                  }
                                />
                              ) : (
                                "—"
                              )}
                            </td>
                          ) : null}
                          {showExpiryColumn ? (
                            <td>
                              {product?.expiry_tracked ? (
                                <Input
                                  id={`grn-line-${index}-expiry-date`}
                                  aria-label={t(
                                    "purchasing.expiry-date-for-sku-line-line-number",
                                    "Expiry date for {sku} (line {lineNumber})",
                                    { sku: draft.sku, lineNumber: draft.lineNumber },
                                  )}
                                  type="date"
                                  value={draft.expiryDate}
                                  aria-invalid={
                                    isEntered(draft) && draft.expiryDate === ""
                                      ? true
                                      : undefined
                                  }
                                  onChange={(event) =>
                                    updateDraft(index, {
                                      expiryDate: event.target.value,
                                    })
                                  }
                                />
                              ) : (
                                "—"
                              )}
                            </td>
                          ) : null}
                          <td className="num">
                            <Input
                              id={`grn-line-${index}-unit-cost`}
                              aria-label={t(
                                "purchasing.recorded-unit-cost-for-sku-line-line-number",
                                "Recorded unit cost for {sku} (line {lineNumber})",
                                { sku: draft.sku, lineNumber: draft.lineNumber },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.unitCost}
                              autoComplete="off"
                              placeholder={
                                expectedCost ? formatMoneyGBP(expectedCost) : "0.00"
                              }
                              aria-invalid={costInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(index, { unitCost: event.target.value })
                              }
                            />
                            {priceVariance ? (
                              <p className="field-hint">
                                {t(
                                  "purchasing.differs-from-po-cost-a-price-discrepancy",
                                  "Differs from PO cost — a price discrepancy will be raised",
                                )}
                              </p>
                            ) : expectedCost ? (
                              <p className="field-hint">
                                {t(
                                  "purchasing.po-cost-expected-cost",
                                  "PO cost {expectedCost}",
                                  { expectedCost: formatMoneyGBP(expectedCost) },
                                )}
                              </p>
                            ) : null}
                          </td>
                          <td>
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "4px",
                              }}
                            >
                              <Select
                                id={`grn-line-${index}-discrepancy-type`}
                                aria-label={t(
                                  "purchasing.manual-discrepancy-for-sku-line-line-number",
                                  "Manual discrepancy for {sku} (line {lineNumber})",
                                  { sku: draft.sku, lineNumber: draft.lineNumber },
                                )}
                                value={draft.discrepancyType}
                                onChange={(event) =>
                                  updateDraft(index, {
                                    discrepancyType: event.target.value,
                                  })
                                }
                              >
                                {MANUAL_DISCREPANCY_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </Select>
                              {draft.discrepancyType ? (
                                <>
                                  <Input
                                    id={`grn-line-${index}-discrepancy-notes`}
                                    aria-label={t(
                                      "purchasing.discrepancy-notes-for-sku-line-line-number",
                                      "Discrepancy notes for {sku} (line {lineNumber})",
                                      { sku: draft.sku, lineNumber: draft.lineNumber },
                                    )}
                                    value={draft.discrepancyNotes}
                                    autoComplete="off"
                                    maxLength={1000}
                                    placeholder={t("purchasing.notes", "Notes *")}
                                    aria-invalid={
                                      draft.discrepancyNotes.trim() === ""
                                        ? true
                                        : undefined
                                    }
                                    onChange={(event) =>
                                      updateDraft(index, {
                                        discrepancyNotes: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    id={`grn-line-${index}-evidence-reference`}
                                    aria-label={t(
                                      "purchasing.evidence-reference-for-sku-line-line-number",
                                      "Evidence reference for {sku} (line {lineNumber})",
                                      { sku: draft.sku, lineNumber: draft.lineNumber },
                                    )}
                                    value={draft.evidenceReference}
                                    autoComplete="off"
                                    maxLength={255}
                                    placeholder={t("purchasing.evidence-ref", "Evidence ref")}
                                    onChange={(event) =>
                                      updateDraft(index, {
                                        evidenceReference: event.target.value,
                                      })
                                    }
                                  />
                                </>
                              ) : null}
                            </div>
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

        <aside className="rail" aria-label={t("purchasing.goods-receipt-checks", "Goods receipt checks")}>
          <Panel aria-labelledby="grn-entry-checks-title">
            <PanelHead
              title={t("common.checks", "Checks")}
              id="grn-entry-checks-title"
              meta={t("common.before-posting", "Before posting")}
            />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li
                    key={check.label}
                    className={check.ok ? "check-ok" : "check-warn"}
                  >
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note">
                {t(
                  "purchasing.posting-creates-the-grn-stock-in-and",
                  "Posting creates the GRN, stock in and GRNI journal together. over-tolerance and price differences raise discrepancies without blocking. A posted receipt cannot be edited — use reverse to correct it.",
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
                {posting ? t("common.action-posting", "Posting…") : t("purchasing.post-receipt", "Post receipt")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
