import { z } from "zod";

import {
  compareDecimalStrings,
  isValidUnsignedDecimal,
  normalizeDecimalText,
} from "@/features/ledger/format";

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
      ctx.addIssue({ code: "custom", message: `${label} is required.` });
      return;
    }
    if (!isValidQuantityText(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be a number with at most 4 decimal places.`,
      });
      return;
    }
    if (!allowZero && compareDecimalStrings(text, "0") <= 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be greater than zero.`,
      });
    }
  });
}

export const movementLineSchema = z.object({
  productId: z.string().min(1, "Product is required."),
  locationId: z.string(),
  sourceLocationId: z.string(),
  destinationLocationId: z.string(),
  destinationWarehouseId: z.string(),
  // Format only here; positivity is type-dependent (counted qty may be 0).
  quantity: quantityField("Quantity", true),
  unitCost: z.string(),
  // Lot/serial capture for receipts of tracked products (feature 08).
  // Required-ness depends on the chosen product's tracking flags, so the
  // entry screen checks it there; the server re-validates (P2I-29/31).
  lotNumber: z.string().max(100, "Lot number must be 100 characters or fewer."),
  serialNumber: z
    .string()
    .max(100, "Serial number must be 100 characters or fewer."),
  expiryDate: z.string(),
});

export type MovementLineFormValues = z.infer<typeof movementLineSchema>;

export const movementFormSchema = z
  .object({
    movementType: z.enum(["IN", "OUT", "MOVE", "ADJUST", "TRANSFER"], {
      message: "Movement type is required.",
    }),
    warehouseId: z.string().min(1, "Warehouse is required."),
    reason: z.string().trim().max(255, "Reason must be 255 characters or fewer."),
    capacityOverride: z.boolean(),
    lines: z.array(movementLineSchema).min(1, "At least one line is required."),
  })
  .superRefine((values, ctx) => {
    if (values.movementType === "ADJUST" && values.reason.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Reason is required for an adjustment.",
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
          message: `Line ${index + 1}: quantity must be greater than zero.`,
        });
      }
      if (values.movementType === "IN") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: `Line ${index + 1}: location is required.`,
          });
        }
        const cost = line.unitCost.trim();
        if (!cost) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: `Line ${index + 1}: unit cost is required for a receipt.`,
          });
        } else if (!isValidUnitCost(cost)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: `Line ${index + 1}: unit cost must be a number of 0 or more.`,
          });
        }
      }
      if (values.movementType === "OUT" && !line.locationId) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "locationId"],
          message: `Line ${index + 1}: location is required.`,
        });
      }
      if (values.movementType === "ADJUST") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: `Line ${index + 1}: location is required.`,
          });
        }
        if (!isCountedQuantity(line.quantity)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "quantity"],
            message: `Line ${index + 1}: counted quantity must be a number of 0 or more.`,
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
            message: `Line ${index + 1}: source and destination locations are required.`,
          });
        } else if (
          line.sourceLocationId === line.destinationLocationId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationLocationId"],
            message: `Line ${index + 1}: source and destination must differ.`,
          });
        }
        if (
          values.movementType === "TRANSFER" &&
          !line.destinationWarehouseId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationWarehouseId"],
            message: `Line ${index + 1}: destination warehouse is required.`,
          });
        }
      }
    });
  });

export type MovementFormValues = z.infer<typeof movementFormSchema>;
