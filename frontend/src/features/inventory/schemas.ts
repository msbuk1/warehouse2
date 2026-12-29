import { z } from "zod";

import {
  compareDecimalStrings,
  isValidUnsignedDecimal,
  normalizeDecimalText,
} from "@/features/ledger/format";
import { t } from "@/lib/labels";

/**
 * Decimal-string validation for stock quantities and costs (feature 07).
 * Quantities allow at most 4 decimal places (backend NUMERIC(_,4)); every
 * check runs on the trimmed text via the ledger string helpers — never
 * through a float.
 */

export function isValidQuantityText(value: string): boolean {
  // Unsigned ledger decimal at 4dp: `.8` and `8.` are valid (normalized
  // first so compare points never carry leading-dot text).
  return isValidUnsignedDecimal(normalizeDecimalText(value), 4);
}

/** Quantity for IN/OUT/MOVE/TRANSFER lines: valid text and > 0. */
export function isPositiveQuantity(value: string): boolean {
  const text = normalizeDecimalText(value);
  return isValidQuantityText(text) && compareDecimalStrings(text, "0") > 0;
}

/** Counted quantity for ADJUST lines: valid text and >= 0. */
export function isCountedQuantity(value: string): boolean {
  return isValidQuantityText(value);
}

/** Unit cost (receipt cost): valid text and >= 0. */
export function isValidUnitCost(value: string): boolean {
  return isValidQuantityText(value);
}

function quantityField(label: string, allowZero: boolean) {
  return z.string().superRefine((value, ctx) => {
    const text = normalizeDecimalText(value);
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!isValidQuantityText(text)) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "inventory.label-must-be-a-number-with-at",
          "{label} must be a number with at most 4 decimal places.",
          { label },
        ),
      });
      return;
    }
    if (!allowZero && compareDecimalStrings(text, "0") <= 0) {
      ctx.addIssue({
        code: "custom",
        message: t("common.label-must-be-greater-than-zero", "{label} must be greater than zero.", { label }),
      });
    }
  });
}

export const movementLineSchema = z.object({
  productId: z.string().min(1, t("common.product-is-required", "Product is required.")),
  locationId: z.string(),
  sourceLocationId: z.string(),
  destinationLocationId: z.string(),
  destinationWarehouseId: z.string(),
  // Format only here; positivity is type-dependent (counted qty may be 0).
  quantity: quantityField(t("common.quantity", "Quantity"), true),
  unitCost: z.string(),
  // Lot/serial capture for receipts of tracked products (feature 08).
  // Required-ness depends on the chosen product's tracking flags, so the
  // entry screen checks it there; the server re-validates (P2I-29/31).
  lotNumber: z.string().max(100, t(
    "inventory.lot-number-must-be-100-characters-or",
    "Lot number must be 100 characters or fewer.",
  )),
  serialNumber: z
    .string()
    .max(100, t(
      "inventory.serial-number-must-be-100-characters-or",
      "Serial number must be 100 characters or fewer.",
    )),
  expiryDate: z.string(),
});

export type MovementLineFormValues = z.infer<typeof movementLineSchema>;

export const movementFormSchema = z
  .object({
    movementType: z.enum(["IN", "OUT", "MOVE", "ADJUST", "TRANSFER"], {
      message: t("inventory.movement-type-is-required", "Movement type is required."),
    }),
    warehouseId: z.string().min(1, t("common.warehouse-is-required", "Warehouse is required.")),
    reason: z.string().trim().max(255, t("inventory.reason-must-be-255-characters-or-fewer", "Reason must be 255 characters or fewer.")),
    capacityOverride: z.boolean(),
    lines: z.array(movementLineSchema).min(1, t("inventory.at-least-one-line-is-required", "At least one line is required.")),
  })
  .superRefine((values, ctx) => {
    if (values.movementType === "ADJUST" && values.reason.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: t("inventory.reason-is-required-for-an-adjustment", "Reason is required for an adjustment."),
      });
    }
    values.lines.forEach((line, index) => {
      if (
        values.movementType !== "ADJUST" &&
        !isPositiveQuantity(line.quantity)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "quantity"],
          message: t(
            "inventory.line-index-quantity-must-be-greater-than",
            "Line {index}: quantity must be greater than zero.",
            { index: index + 1 },
          ),
        });
      }
      if (values.movementType === "IN") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: t(
              "inventory.line-index-location-is-required",
              "Line {index}: location is required.",
              { index: index + 1 },
            ),
          });
        }
        const cost = line.unitCost.trim();
        if (!cost) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: t(
              "inventory.line-index-unit-cost-is-required-for",
              "Line {index}: unit cost is required for a receipt.",
              { index: index + 1 },
            ),
          });
        } else if (!isValidUnitCost(cost)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: t(
              "inventory.line-index-unit-cost-must-be-a",
              "Line {index}: unit cost must be a number of 0 or more.",
              { index: index + 1 },
            ),
          });
        }
      }
      if (values.movementType === "OUT" && !line.locationId) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "locationId"],
          message: t(
            "inventory.line-index-location-is-required",
            "Line {index}: location is required.",
            { index: index + 1 },
          ),
        });
      }
      if (values.movementType === "ADJUST") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: t(
              "inventory.line-index-location-is-required",
              "Line {index}: location is required.",
              { index: index + 1 },
            ),
          });
        }
        if (!isCountedQuantity(line.quantity)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "quantity"],
            message: t(
              "inventory.line-index-counted-quantity-must-be-a",
              "Line {index}: counted quantity must be a number of 0 or more.",
              { index: index + 1 },
            ),
          });
        }
      }
      if (
        values.movementType === "MOVE" ||
        values.movementType === "TRANSFER"
      ) {
        if (!line.sourceLocationId || !line.destinationLocationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "sourceLocationId"],
            message: t(
              "inventory.line-index-source-and-destination-locations-are",
              "Line {index}: source and destination locations are required.",
              { index: index + 1 },
            ),
          });
        } else if (
          line.sourceLocationId === line.destinationLocationId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationLocationId"],
            message: t(
              "inventory.line-index-source-and-destination-must-differ",
              "Line {index}: source and destination must differ.",
              { index: index + 1 },
            ),
          });
        }
        if (
          values.movementType === "TRANSFER" &&
          !line.destinationWarehouseId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationWarehouseId"],
            message: t(
              "inventory.line-index-destination-warehouse-is-required",
              "Line {index}: destination warehouse is required.",
              { index: index + 1 },
            ),
          });
        }
      }
    });
  });

export type MovementFormValues = z.infer<typeof movementFormSchema>;
