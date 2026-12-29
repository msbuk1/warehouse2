import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { useToast } from "@/components/ui/toast";
import type { ProductRecord } from "@/lib/api/catalog";
import type { LocationRecord, WarehouseRecord } from "@/lib/api/warehouse";
import {
  locationsQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { t } from "@/lib/labels";
import type { MovementFormType } from "./api";
import { apiErrorMessage } from "./errors";
import {
  postAdjustmentAndInvalidate,
  postMovementAndInvalidate,
  postTransferAndInvalidate,
} from "./queries";
import {
  isCountedQuantity,
  isPositiveQuantity,
  isValidQuantityText,
  isValidUnitCost,
  movementFormSchema,
  type MovementLineFormValues,
} from "./schemas";

export interface MovementEntryPageProps {
  presetType?: MovementFormType;
  canPost: boolean;
  canAdjust: boolean;
  canCapacityOverride: boolean;
}

interface DraftLine extends MovementLineFormValues {
  key: string;
}

let lineCounter = 0;

function blankLine(): DraftLine {
  lineCounter += 1;
  return {
    key: `line-${lineCounter}`,
    productId: "",
    locationId: "",
    sourceLocationId: "",
    destinationLocationId: "",
    destinationWarehouseId: "",
    quantity: "",
    unitCost: "",
    lotNumber: "",
    serialNumber: "",
    expiryDate: "",
  };
}

const TYPE_OPTIONS = [
  { value: "IN", label: t("inventory.in", "In") },
  { value: "OUT", label: t("inventory.out", "Out") },
  { value: "MOVE", label: t("inventory.move", "Move") },
  { value: "ADJUST", label: t("inventory.adjust", "Adjust") },
  { value: "TRANSFER", label: t("inventory.transfer", "Transfer") },
];

interface MovementCheck {
  label: string;
  value: string;
  ok: boolean;
}

/**
 * Transactional-document entry screen (feature 07) for stock movements,
 * adjustments and inter-warehouse transfers. Posts on entry through the
 * stock engine endpoints; there is no draft state. Receipt lines for
 * lot/serial-tracked products carry the lot data the stock engine requires
 * (feature 08); other products show no lot fields.
 */
export function MovementEntryPage({
  presetType = "IN",
  canPost,
  canAdjust,
  canCapacityOverride,
}: MovementEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [movementType, setMovementType] = useState<MovementFormType>(presetType);
  const [warehouseId, setWarehouseId] = useState("");
  const [reason, setReason] = useState("");
  const [capacityOverride, setCapacityOverride] = useState(false);
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const [pickerLineIndex, setPickerLineIndex] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouses = useMemo<WarehouseRecord[]>(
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
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locations = useMemo<LocationRecord[]>(
    () => locationsQuery.data?.data ?? [],
    [locationsQuery.data?.data],
  );
  const locationById = useMemo(
    () => new Map(locations.map((row) => [row.id, row])),
    [locations],
  );
  const locationsIn = (warehouse: string) =>
    warehouse
      ? locations.filter((row) => row.warehouse_id === warehouse)
      : [];

  const isAdjust = movementType === "ADJUST";
  const isTransfer = movementType === "TRANSFER";
  const isMoveLike = movementType === "MOVE" || isTransfer;
  const typePermitted = isAdjust ? canAdjust : canPost;

  const lineComplete = (line: DraftLine): boolean => {
    if (!line.productId) {
      return false;
    }
    if (isMoveLike) {
      const source = locationById.get(line.sourceLocationId);
      if (!source || source.warehouse_id !== warehouseId) {
        return false;
      }
      if (isTransfer) {
        if (
          !line.destinationWarehouseId ||
          line.destinationWarehouseId === warehouseId
        ) {
          return false;
        }
        const destination = locationById.get(line.destinationLocationId);
        return (
          Boolean(destination) &&
          destination?.warehouse_id === line.destinationWarehouseId
        );
      }
      const destination = locationById.get(line.destinationLocationId);
      return (
        Boolean(destination) && destination?.warehouse_id === warehouseId
      );
    }
    const location = locationById.get(line.locationId);
    return Boolean(location) && location?.warehouse_id === warehouseId;
  };

  const locationsDiffer = lines.every(
    (line) =>
      !isMoveLike ||
      (line.sourceLocationId !== "" &&
        line.destinationLocationId !== "" &&
        line.sourceLocationId !== line.destinationLocationId),
  );

  const quantitiesValid = lines.every((line) =>
    isAdjust
      ? isCountedQuantity(line.quantity)
      : isPositiveQuantity(line.quantity),
  );

  const unitCostsValid =
    movementType !== "IN" ||
    lines.every((line) => isValidUnitCost(line.unitCost));

  // Feature 08: a receipt line for a tracked product must carry its lot or
  // serial number, plus an expiry date when the product is expiry-tracked.
  const selectedProducts = lines.map((line) =>
    line.productId ? productById.get(line.productId) : undefined,
  );
  const anyLotTracked = selectedProducts.some(
    (product) => product?.lot_tracked,
  );
  const anySerialTracked = selectedProducts.some(
    (product) => product?.serial_tracked,
  );
  const anyExpiryTracked = selectedProducts.some(
    (product) => product?.expiry_tracked,
  );
  const lotDataValid =
    movementType !== "IN" ||
    lines.every((line, index) => {
      const product = selectedProducts[index];
      if (!product) {
        return true;
      }
      if (product.lot_tracked && !line.lotNumber.trim()) {
        return false;
      }
      if (product.serial_tracked && !line.serialNumber.trim()) {
        return false;
      }
      if (product.expiry_tracked && !line.expiryDate) {
        return false;
      }
      return true;
    });
  const showLotColumn = movementType === "IN" && anyLotTracked;
  const showSerialColumn = movementType === "IN" && anySerialTracked;
  const showExpiryColumn = movementType === "IN" && anyExpiryTracked;

  const checks: MovementCheck[] = [
    {
      label: t("common.permission", "Permission"),
      value: typePermitted ? (isAdjust ? t("inventory.adjust", "Adjust") : t("inventory.post", "Post")) : t("common.denied", "Denied"),
      ok: typePermitted,
    },
    {
      label: t("common.warehouse", "Warehouse"),
      value: warehouseId ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: Boolean(warehouseId),
    },
    {
      label: t("inventory.lines-complete", "Lines complete"),
      value: lines.every(lineComplete) ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: lines.every(lineComplete),
    },
    ...(isMoveLike
      ? [
          {
            label: t("inventory.locations-differ", "Locations differ"),
            value: locationsDiffer ? t("common.yes", "Yes") : t("common.no", "No"),
            ok: locationsDiffer,
          } satisfies MovementCheck,
        ]
      : []),
    {
      label: isAdjust ? t("inventory.counted-qty-valid", "Counted qty valid") : t("inventory.quantities-valid", "Quantities valid"),
      value: quantitiesValid ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: quantitiesValid,
    },
    ...(movementType === "IN"
      ? [
          {
            label: t("inventory.unit-costs", "Unit costs"),
            value: unitCostsValid ? t("common.set", "Set") : t("inventory.missing", "Missing"),
            ok: unitCostsValid,
          } satisfies MovementCheck,
        ]
      : []),
    ...(movementType === "IN" &&
    (anyLotTracked || anySerialTracked || anyExpiryTracked)
      ? [
          {
            label: t("inventory.lot-data", "Lot data"),
            value: lotDataValid ? t("common.set", "Set") : t("inventory.missing", "Missing"),
            ok: lotDataValid,
          } satisfies MovementCheck,
        ]
      : []),
    ...(isAdjust
      ? [
          {
            label: t("common.reason", "Reason"),
            value: reason.trim() ? t("common.set", "Set") : t("common.required", "Required"),
            ok: reason.trim() !== "",
          } satisfies MovementCheck,
        ]
      : []),
  ];
  const canSubmit = checks.every((check) => check.ok);

  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  };

  const save = useMutation({
    mutationFn: async () => {
      const candidate = {
        movementType,
        warehouseId,
        reason: reason.trim(),
        capacityOverride,
        lines: lines.map((line) => ({
          productId: line.productId,
          locationId: line.locationId,
          sourceLocationId: line.sourceLocationId,
          destinationLocationId: line.destinationLocationId,
          destinationWarehouseId: line.destinationWarehouseId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          lotNumber: line.lotNumber,
          serialNumber: line.serialNumber,
          expiryDate: line.expiryDate,
        })),
      };
      const parsed = movementFormSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues[0]?.message ?? t("inventory.the-movement-is-incomplete", "The movement is incomplete."),
        );
      }
      if (isAdjust) {
        return postAdjustmentAndInvalidate(queryClient, {
          warehouse_id: warehouseId,
          reason: reason.trim(),
          lines: lines.map((line) => ({
            product_id: line.productId,
            location_id: line.locationId,
            counted_quantity: line.quantity.trim(),
          })),
        });
      }
      if (isTransfer) {
        return postTransferAndInvalidate(queryClient, {
          warehouse_id: warehouseId,
          capacity_override: capacityOverride,
          lines: lines.map((line) => ({
            product_id: line.productId,
            source_location_id: line.sourceLocationId,
            destination_location_id: line.destinationLocationId,
            quantity: line.quantity.trim(),
          })),
        });
      }
      return postMovementAndInvalidate(queryClient, {
        movement_type: movementType,
        warehouse_id: warehouseId,
        capacity_override: capacityOverride,
        lines: lines.map((line) => {
          if (movementType === "MOVE") {
            return {
              product_id: line.productId,
              source_location_id: line.sourceLocationId,
              destination_location_id: line.destinationLocationId,
              quantity: line.quantity.trim(),
            };
          }
          return {
            product_id: line.productId,
            location_id: line.locationId,
            quantity: line.quantity.trim(),
            ...(movementType === "IN"
              ? { unit_cost: line.unitCost.trim() }
              : {}),
            // Lot data only where the user entered it (tracked receipts).
            ...(line.lotNumber.trim()
              ? { lot_number: line.lotNumber.trim() }
              : {}),
            ...(line.serialNumber.trim()
              ? { serial_number: line.serialNumber.trim() }
              : {}),
            ...(line.expiryDate ? { expiry_date: line.expiryDate } : {}),
          };
        }),
      });
    },
    onSuccess: (created) => {
      showToast(t("inventory.stock-document-posted", "Stock document posted."));
      void navigate({
        to: "/inventory/documents/$documentId",
        params: { documentId: created.id },
      });
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, t("inventory.the-stock-document-could-not-be-posted", "The stock document could not be posted.")),
      );
    },
  });

  const isDirty =
    warehouseId !== "" ||
    reason.trim() !== "" ||
    capacityOverride ||
    lines.some(
      (line) =>
        line.productId !== "" ||
        line.locationId !== "" ||
        line.sourceLocationId !== "" ||
        line.destinationLocationId !== "" ||
        line.destinationWarehouseId !== "" ||
        line.quantity.trim() !== "" ||
        line.unitCost.trim() !== "" ||
        line.lotNumber.trim() !== "" ||
        line.serialNumber.trim() !== "" ||
        line.expiryDate !== "",
    );

  const locationOptions = (warehouse: string) => locationsIn(warehouse);

  const renderLocationSelect = (
    line: DraftLine,
    index: number,
    field: "locationId" | "sourceLocationId" | "destinationLocationId",
    warehouse: string,
    ariaLabel: string,
  ) => {
    const idSuffix =
      field === "locationId"
        ? "location"
        : field === "sourceLocationId"
          ? "source-location"
          : "destination-location";
    return (
      <Select
        id={`stock-line-${index}-${idSuffix}`}
        aria-label={ariaLabel}
        value={line[field]}
        onChange={(event) => updateLine(index, { [field]: event.target.value })}
      >
        <option value="">
          {warehouse ? t("common.select-location", "Select location") : t("inventory.select-warehouse-first", "Select warehouse first")}
        </option>
        {locationOptions(warehouse).map((location) => (
          <option key={location.id} value={location.id}>
            {location.code}
            {location.name ? ` · ${location.name}` : ""}
          </option>
        ))}
      </Select>
    );
  };

  return (
    <>
      <PageHeader
        documentRail
        title={t("inventory.new-movement", "New movement")}
        subtitle={t("inventory.posts-on-entry-there-is-no-draft", "Posts on entry · There is no draft state")}
        breadcrumbs={[
          { label: t("common.inventory", "Inventory") },
          { label: t("inventory.movements", "Movements"), to: "/inventory/movements" },
          { label: t("inventory.new-movement", "New movement") },
        ]}
        unsaved={isDirty}
        actions={
          <Link className="btn" to="/inventory/movements">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
        </div>
      ) : null}
      {!typePermitted ? (
        <div className="error-state" role="alert">
          {" "}
          {isAdjust
            ? t(
              "inventory.inventory-stock-adjust-is-required-to-post",
              "inventory:stock:adjust is required to post an adjustment.",
            )
            : t(
              "inventory.inventory-stock-post-is-required-to-post",
              "inventory:stock:post is required to post a movement.",
            )}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="stock-movement-meta-title">
            <PanelHead title={t("inventory.movement", "Movement")} id="stock-movement-meta-title" meta={t("common.entry", "Entry")} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.type", "Type")}</span>
                <SegmentedControl
                  label={t("inventory.movement-type", "Movement type")}
                  options={TYPE_OPTIONS}
                  value={movementType}
                  onChange={(value) =>
                    setMovementType(value as MovementFormType)
                  }
                />
              </div>
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="stock-warehouse">
                  {t("common.warehouse", "Warehouse")}
                </label>
                <Select
                  id="stock-warehouse"
                  aria-label={t("common.warehouse", "Warehouse")}
                  value={warehouseId}
                  onChange={(event) => setWarehouseId(event.target.value)}
                >
                  <option value="">{t("common.select-warehouse", "Select warehouse")}</option>
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} · {warehouse.name}
                    </option>
                  ))}
                </Select>
              </div>
              {isAdjust ? (
                <div className="doc-meta-cell">
                  <label className="doc-meta-label" htmlFor="stock-reason">
                    {t("common.reason-2", "Reason *")}
                  </label>
                  <Input
                    id="stock-reason"
                    aria-label={t("inventory.adjustment-reason", "Adjustment reason")}
                    value={reason}
                    autoComplete="off"
                    maxLength={255}
                    placeholder={t("inventory.required-for-an-adjustment", "Required for an adjustment")}
                    aria-invalid={reason.trim() === "" ? true : undefined}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
              ) : null}
              {canCapacityOverride && !isAdjust ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("inventory.capacity", "Capacity")}</span>
                  <label
                    className="check-control"
                    htmlFor="stock-capacity-override"
                  >
                    <input
                      id="stock-capacity-override"
                      type="checkbox"
                      checked={capacityOverride}
                      onChange={(event) =>
                        setCapacityOverride(event.target.checked)
                      }
                    />
                    <span>{t("inventory.override-location-capacity", "Override location capacity")}</span>
                  </label>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="stock-movement-lines-title">
            <PanelHead
              title={t("common.lines", "Lines")}
              id="stock-movement-lines-title"
              meta={t("common.count-lines", "{count} lines", { count: String(lines.length).padStart(2, "0") })}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-edit-table entry-lines-table">
                <caption className="sr-only">
                  {t(
                    "inventory.stock-movement-lines-with-product-locations-quantity",
                    "Stock movement lines with product, locations, quantity and unit cost.",
                  )}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t("common.product", "Product")}</th>
                    {isMoveLike ? (
                      <>
                        <th scope="col">{t("inventory.source-location", "Source location")}</th>
                        {isTransfer ? (
                          <th scope="col">{t("inventory.destination-warehouse", "Destination warehouse")}</th>
                        ) : null}
                        <th scope="col">{t("inventory.destination-location", "Destination location")}</th>
                      </>
                    ) : (
                      <th scope="col">{t("common.location", "Location")}</th>
                    )}
                    {showLotColumn ? <th scope="col">{t("common.lot", "Lot")}</th> : null}
                    {showSerialColumn ? <th scope="col">{t("common.serial", "Serial")}</th> : null}
                    {showExpiryColumn ? <th scope="col">{t("common.expiry", "Expiry")}</th> : null}
                    <th scope="col" className="num">
                      {isAdjust ? t("inventory.counted-qty", "Counted qty") : t("common.quantity", "Quantity")}
                    </th>
                    {movementType === "IN" ? (
                      <th scope="col" className="num">
                        {t("common.unit-cost", "Unit cost")}
                      </th>
                    ) : null}
                    <th scope="col" className="col-remove">
                      {t("common.line", "Line")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => {
                    const product = line.productId
                      ? productById.get(line.productId)
                      : undefined;
                    const quantityInvalid =
                      line.quantity.trim() !== "" &&
                      !isValidQuantityText(line.quantity);
                    return (
                      <tr key={line.key}>
                        <td>
                          <div className="lookup-control">
                            <Input
                              id={`stock-line-${index}-product`}
                              aria-label={t("inventory.product-for-line-index", "Product for line {index}", { index: index + 1 })}
                              readOnly
                              value={
                                product
                                  ? `${product.sku} · ${product.description}`
                                  : productsQuery.isPending
                                    ? "Loading…"
                                    : ""
                              }
                              placeholder={t("common.select-product", "Select product")}
                              onClick={() => setPickerLineIndex(index)}
                            />
                            <Button
                              type="button"
                              size="sm"
                              aria-label={t(
                                "common.browse-product-for-line-index",
                                "Browse product for line {index}",
                                { index: index + 1 },
                              )}
                              onClick={() => setPickerLineIndex(index)}
                            >
                              {t("common.action-browse", "Browse")}
                            </Button>
                          </div>
                        </td>
                        {isMoveLike ? (
                          <>
                            <td>
                              {renderLocationSelect(
                                line,
                                index,
                                "sourceLocationId",
                                warehouseId,
                                t(
                                  "inventory.source-location-for-line-index",
                                  "Source location for line {index}",
                                  { index: index + 1 },
                                ),
                              )}
                            </td>
                            {isTransfer ? (
                              <td>
                                <Select
                                  id={`stock-line-${index}-destination-warehouse`}
                                  aria-label={t(
                                    "inventory.destination-warehouse-for-line-index",
                                    "Destination warehouse for line {index}",
                                    { index: index + 1 },
                                  )}
                                  value={line.destinationWarehouseId}
                                  onChange={(event) =>
                                    updateLine(index, {
                                      destinationWarehouseId:
                                        event.target.value,
                                      destinationLocationId: "",
                                    })
                                  }
                                >
                                  <option value="">{t("common.select-warehouse", "Select warehouse")}</option>
                                  {warehouses.map((warehouse) => (
                                    <option
                                      key={warehouse.id}
                                      value={warehouse.id}
                                    >
                                      {warehouse.code} · {warehouse.name}
                                    </option>
                                  ))}
                                </Select>
                              </td>
                            ) : null}
                            <td>
                              {renderLocationSelect(
                                line,
                                index,
                                "destinationLocationId",
                                isTransfer
                                  ? line.destinationWarehouseId
                                  : warehouseId,
                                t(
                                  "inventory.destination-location-for-line-index",
                                  "Destination location for line {index}",
                                  { index: index + 1 },
                                ),
                              )}
                            </td>
                          </>
                        ) : (
                          <td>
                            {renderLocationSelect(
                              line,
                              index,
                              "locationId",
                              warehouseId,
                              t("inventory.location-for-line-index", "Location for line {index}", { index: index + 1 }),
                            )}
                          </td>
                        )}
                        {showLotColumn ? (
                          <td>
                            {product?.lot_tracked ? (
                              <Input
                                id={`stock-line-${index}-lot-number`}
                                aria-label={t("inventory.lot-number-for-line-index", "Lot number for line {index}", { index: index + 1 })}
                                value={line.lotNumber}
                                autoComplete="off"
                                maxLength={100}
                                placeholder={t("common.lot-number", "Lot number")}
                                aria-invalid={
                                  line.lotNumber.trim() === ""
                                    ? true
                                    : undefined
                                }
                                onChange={(event) =>
                                  updateLine(index, {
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
                                id={`stock-line-${index}-serial-number`}
                                aria-label={t(
                                  "inventory.serial-number-for-line-index",
                                  "Serial number for line {index}",
                                  { index: index + 1 },
                                )}
                                value={line.serialNumber}
                                autoComplete="off"
                                maxLength={100}
                                placeholder={t("common.serial-number", "Serial number")}
                                aria-invalid={
                                  line.serialNumber.trim() === ""
                                    ? true
                                    : undefined
                                }
                                onChange={(event) =>
                                  updateLine(index, {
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
                                id={`stock-line-${index}-expiry-date`}
                                aria-label={t("inventory.expiry-date-for-line-index", "Expiry date for line {index}", { index: index + 1 })}
                                type="date"
                                value={line.expiryDate}
                                aria-invalid={
                                  !line.expiryDate ? true : undefined
                                }
                                onChange={(event) =>
                                  updateLine(index, {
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
                            id={`stock-line-${index}-quantity`}
                            aria-label={
                              isAdjust
                                ? t(
                                  "inventory.counted-quantity-for-line-index",
                                  "Counted quantity for line {index}",
                                  { index: index + 1 },
                                )
                                : t("common.quantity-for-line-index", "Quantity for line {index}", { index: index + 1 })
                            }
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={line.quantity}
                            autoComplete="off"
                            placeholder="0"
                            aria-invalid={quantityInvalid ? true : undefined}
                            onChange={(event) =>
                              updateLine(index, {
                                quantity: event.target.value,
                              })
                            }
                          />
                        </td>
                        {movementType === "IN" ? (
                          <td className="num">
                            <Input
                              id={`stock-line-${index}-unit-cost`}
                              aria-label={t("inventory.unit-cost-for-line-index", "Unit cost for line {index}", { index: index + 1 })}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={line.unitCost}
                              autoComplete="off"
                              placeholder="0.00"
                              aria-invalid={
                                line.unitCost.trim() !== "" &&
                                !isValidUnitCost(line.unitCost)
                                  ? true
                                  : undefined
                              }
                              onChange={(event) =>
                                updateLine(index, {
                                  unitCost: event.target.value,
                                })
                              }
                            />
                          </td>
                        ) : null}
                        <td className="col-remove">
                          <Button
                            type="button"
                            size="sm"
                            aria-label={t("common.remove-line-index", "Remove line {index}", { index: index + 1 })}
                            disabled={lines.length <= 1}
                            onClick={() =>
                              setLines((current) =>
                                current.filter((_, i) => i !== index),
                              )
                            }
                          >
                            ×
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <Button
                  type="button"
                  onClick={() => setLines((current) => [...current, blankLine()])}
                >
                  {t("common.add-line", "Add line")}
                </Button>
                {movementType === "IN" ? (
                  <p className="doc-summary-note">
                    {t(
                      "inventory.unit-cost-is-the-receipt-cost-blends",
                      "Unit cost is the receipt cost · Blends WAC",
                    )}
                  </p>
                ) : null}
              </div>
            </div>
          </Panel>
        </div>

        <aside className="rail" aria-label={t("inventory.movement-checks", "Movement checks")}>
          <Panel aria-labelledby="stock-movement-checks-title">
            <PanelHead
              title={t("common.checks", "Checks")}
              id="stock-movement-checks-title"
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
                  "inventory.a-stock-document-posts-on-entry-there",
                  "A stock document posts on entry. There is no draft state.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit || save.isPending}
                onClick={() => {
                  setFormError(null);
                  save.mutate();
                }}
              >
                {save.isPending ? t("common.action-posting", "Posting…") : t("inventory.action-post", "Post")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>

      <EntityPicker
        open={pickerLineIndex !== null}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("inventory.active-products-that-can-be-moved", "Active products that can be moved.")}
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
            header: t("common.description", "Description"),
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.") : undefined
        }
        addedKeys={
          pickerLineIndex !== null && lines[pickerLineIndex]?.productId
            ? [lines[pickerLineIndex].productId]
            : []
        }
        emptyMessage={t("common.no-active-products", "No active products")}
        onSelect={(row) => {
          if (pickerLineIndex !== null) {
            updateLine(pickerLineIndex, { productId: row.id });
          }
          setPickerLineIndex(null);
        }}
        onClose={() => setPickerLineIndex(null)}
      />
    </>
  );
}
