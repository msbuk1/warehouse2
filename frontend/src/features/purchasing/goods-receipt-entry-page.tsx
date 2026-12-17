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
      label: "PERMISSION",
      value: canCreate ? "CREATE" : "DENIED",
      ok: canCreate,
    },
    {
      label: "PURCHASE ORDER",
      value: poDetail
        ? RECEIVABLE_PO_STATUSES.includes(poDetail.status)
          ? statusLabel(poDetail.status)
          : "NOT RECEIVABLE"
        : purchaseOrderId
          ? "LOADING"
          : "NOT SET",
      ok: Boolean(poDetail) && RECEIVABLE_PO_STATUSES.includes(poDetail?.status ?? 0),
    },
    {
      label: "LINES TO RECEIVE",
      value: enteredDrafts.length > 0 ? `${enteredDrafts.length} SET` : "NONE SET",
      ok: enteredDrafts.length > 0,
    },
    {
      label: "QUANTITIES",
      value:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk)
          ? "VALID"
          : "INVALID",
      ok:
        enteredDrafts.length > 0 &&
        enteredDrafts.every((draft) => lineChecks(draft).quantityOk),
    },
    {
      label: "LOCATIONS",
      value: enteredDrafts.every((draft) => lineChecks(draft).locationOk)
        ? "SET"
        : "MISSING",
      ok: enteredDrafts.every((draft) => lineChecks(draft).locationOk),
    },
    {
      label: "LOT DATA",
      value: enteredDrafts.every((draft) => lineChecks(draft).lotOk)
        ? "SET"
        : "MISSING",
      ok: enteredDrafts.every((draft) => lineChecks(draft).lotOk),
    },
    {
      label: "DISCREPANCY NOTES",
      value: enteredDrafts.every((draft) => lineChecks(draft).discrepancyOk)
        ? "SET"
        : "REQUIRED",
      ok: enteredDrafts.every((draft) => lineChecks(draft).discrepancyOk),
    },
    {
      label: "UNIT COSTS",
      value: enteredDrafts.every((draft) => lineChecks(draft).costOk)
        ? "VALID"
        : "INVALID",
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
          ? `GOODS RECEIPT POSTED. ${raised} DISCREPANCIES RAISED.`
          : "GOODS RECEIPT POSTED.",
      );
      void navigate({
        to: "/purchasing/goods-receipts/$goodsReceiptId",
        params: { goodsReceiptId: created.data.id },
      });
    } catch (error) {
      setFormError(
        apiErrorMessage(error, "THE GOODS RECEIPT COULD NOT BE POSTED."),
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
        title="NEW GOODS RECEIPT"
        subtitle="POSTS ON ENTRY · STOCK AND GRNI COMMIT TOGETHER"
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "GOODS RECEIPTS", to: "/purchasing/goods-receipts" },
          { label: "NEW RECEIPT" },
        ]}
        actions={
          <Link className="btn" to="/purchasing/goods-receipts">
            [ CANCEL ]
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          [!] {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          [!] purchasing:receipt:create IS REQUIRED TO POST A GOODS RECEIPT.
        </div>
      ) : null}
      {poNotReceivable ? (
        <div className="error-state" role="alert">
          [!] GOODS CAN ONLY BE RECEIVED AGAINST A CONFIRMED OR PARTIALLY
          RECEIVED PURCHASE ORDER. THIS ORDER IS{" "}
          {poDetail ? statusLabel(poDetail.status) : ""}.
        </div>
      ) : null}

      <Panel aria-labelledby="grn-entry-meta-title">
        <PanelHead title="RECEIPT" id="grn-entry-meta-title" meta="ENTRY" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="grn-po">
              PURCHASE ORDER *
            </label>
            <Select
              id="grn-po"
              aria-label="Purchase order"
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
                  ? "LOADING PURCHASE ORDERS"
                  : "SELECT PURCHASE ORDER"}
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
              RECEIPT DATE
            </label>
            <Input
              id="grn-receipt-date"
              aria-label="Receipt date"
              type="date"
              value={receiptDate}
              onChange={(event) => setReceiptDate(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="grn-reference">
              REFERENCE
            </label>
            <Input
              id="grn-reference"
              aria-label="Reference"
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder="E.G. DELIVERY NOTE 8841"
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">SUPPLIER / WAREHOUSE</span>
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
              ? "OVER-RECEIPT TOLERANCE: LOADING COMPANY SETTINGS ..."
              : settingsQuery.isError
                ? "OVER-RECEIPT TOLERANCE UNAVAILABLE WITHOUT SETTINGS ACCESS — RECEIPTS STILL POST; DISCREPANCIES RAISE OUTSIDE THE CONFIGURED TOLERANCE."
                : `OVER-RECEIPT TOLERANCE: ${formatQuantity(tolerance.percent)}% OR ${formatQuantity(tolerance.quantity)} ABSOLUTE, WHICHEVER IS GREATER (COMPANY SETTINGS). INSIDE TOLERANCE RECEIVES NORMALLY; OUTSIDE POSTS AND RAISES A QUANTITY DISCREPANCY.`}
          </p>
          {poDetail ? (
            <p className="doc-summary-note">
              ORDER STATUS:{" "}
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
              title="OPEN LINES"
              id="grn-entry-lines-title"
              meta={
                poDetail
                  ? `${String(drafts.length).padStart(2, "0")} OPEN LINES`
                  : "NO ORDER SELECTED"
              }
            />
            {poQuery.isPending && purchaseOrderId ? (
              <div className="empty-state">
                <strong>LOADING PURCHASE ORDER</strong>
                READING THE OPEN LINES.
              </div>
            ) : poQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!]{" "}
                  {apiErrorMessage(
                    poQuery.error,
                    "THE PURCHASE ORDER COULD NOT BE LOADED.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void poQuery.refetch()}>[ RETRY ]</Button>
                </div>
              </PanelBody>
            ) : !poDetail ? (
              <div className="empty-state">
                <strong>NO PURCHASE ORDER SELECTED</strong>
                SELECT A CONFIRMED OR PARTIALLY RECEIVED ORDER TO RECEIVE
                AGAINST ITS OPEN LINES.
              </div>
            ) : drafts.length === 0 ? (
              <div className="empty-state">
                <strong>NO OPEN LINES</strong>
                EVERY LINE ON THIS ORDER IS RECEIVED OR CLOSED SHORT.
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    Open purchase order lines with ordered, received, closed
                    and open quantities, plus the quantity to receive now.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">DESCRIPTION</th>
                      <th scope="col" className="num">ORDERED</th>
                      <th scope="col" className="num">RECEIVED</th>
                      <th scope="col" className="num">CLOSED</th>
                      <th scope="col" className="num">OPEN</th>
                      <th scope="col" className="num">RECEIVED QTY</th>
                      <th scope="col">LOCATION</th>
                      {showLotColumn ? <th scope="col">LOT</th> : null}
                      {showSerialColumn ? <th scope="col">SERIAL</th> : null}
                      {showExpiryColumn ? <th scope="col">EXPIRY</th> : null}
                      <th scope="col" className="num">UNIT COST</th>
                      <th scope="col">DISCREPANCY</th>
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
                              {stock ? "" : " · NO STOCK MOVEMENT"}
                            </span>
                          </td>
                          <td className="num">{formatQuantity(draft.ordered)}</td>
                          <td className="num">{formatQuantity(draft.received)}</td>
                          <td className="num">{formatQuantity(draft.closed)}</td>
                          <td className="num">{formatQuantity(draft.open)}</td>
                          <td className="num">
                            <Input
                              id={`grn-line-${index}-quantity`}
                              aria-label={`Received quantity for ${draft.sku} (line ${draft.lineNumber})`}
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
                                [!] QUANTITY FOR {draft.uomCode} ALLOWS{" "}
                                {uomPrecision} DECIMAL PLACES
                              </p>
                            ) : qtyInvalid ? (
                              <p className="field-error">[!] QTY MUST BE &gt; 0</p>
                            ) : isEntered(draft) ? (
                              <p className="field-hint">
                                {overTolerance
                                  ? "[!] OVER TOLERANCE — A QUANTITY DISCREPANCY WILL BE RAISED"
                                  : `HEADROOM ${formatQuantity(headroom)} ${draft.uomCode} BEFORE A DISCREPANCY`}
                              </p>
                            ) : settingsQuery.isSuccess ? (
                              <p className="field-hint">
                                HEADROOM {formatQuantity(headroom)} {draft.uomCode}
                              </p>
                            ) : null}
                            {product?.serial_tracked ? (
                              <p className="field-hint">
                                SERIAL-TRACKED: RECEIVE 1 PER LINE
                              </p>
                            ) : null}
                          </td>
                          <td>
                            {stock ? (
                              <Select
                                id={`grn-line-${index}-location`}
                                aria-label={`Location for ${draft.sku} (line ${draft.lineNumber})`}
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
                                    ? "NO LOCATIONS IN WAREHOUSE"
                                    : "SELECT LOCATION"}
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
                                  aria-label={`Lot number for ${draft.sku} (line ${draft.lineNumber})`}
                                  value={draft.lotNumber}
                                  autoComplete="off"
                                  maxLength={100}
                                  placeholder="LOT NUMBER"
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
                                  aria-label={`Serial number for ${draft.sku} (line ${draft.lineNumber})`}
                                  value={draft.serialNumber}
                                  autoComplete="off"
                                  maxLength={100}
                                  placeholder="SERIAL NUMBER"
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
                                  aria-label={`Expiry date for ${draft.sku} (line ${draft.lineNumber})`}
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
                              aria-label={`Recorded unit cost for ${draft.sku} (line ${draft.lineNumber})`}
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
                                [!] DIFFERS FROM PO COST — A PRICE DISCREPANCY WILL
                                BE RAISED
                              </p>
                            ) : expectedCost ? (
                              <p className="field-hint">
                                PO COST {formatMoneyGBP(expectedCost)}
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
                                aria-label={`Manual discrepancy for ${draft.sku} (line ${draft.lineNumber})`}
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
                                    aria-label={`Discrepancy notes for ${draft.sku} (line ${draft.lineNumber})`}
                                    value={draft.discrepancyNotes}
                                    autoComplete="off"
                                    maxLength={1000}
                                    placeholder="NOTES *"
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
                                    aria-label={`Evidence reference for ${draft.sku} (line ${draft.lineNumber})`}
                                    value={draft.evidenceReference}
                                    autoComplete="off"
                                    maxLength={255}
                                    placeholder="EVIDENCE REF"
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

        <aside className="rail" aria-label="Goods receipt checks">
          <Panel aria-labelledby="grn-entry-checks-title">
            <PanelHead
              title="CHECKS"
              id="grn-entry-checks-title"
              meta="BEFORE POSTING"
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
                POSTING CREATES THE GRN, STOCK IN AND GRNI JOURNAL TOGETHER.
                OVER-TOLERANCE AND PRICE DIFFERENCES RAISE DISCREPANCIES
                WITHOUT BLOCKING. A POSTED RECEIPT CANNOT BE EDITED — USE
                REVERSE TO CORRECT IT.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPost}
                onClick={() => void handlePost()}
              >
                {posting ? "[ POSTING ... ]" : "[ POST RECEIPT ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
