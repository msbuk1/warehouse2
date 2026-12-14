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
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!isValidQuantityText(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER WITH AT MOST 4 DECIMAL PLACES.`,
      });
      return;
    }
    if (!allowZero && compareDecimalStrings(text, "0") <= 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE GREATER THAN ZERO.`,
      });
    }
  });
}

export const movementLineSchema = z.object({
  productId: z.string().min(1, "PRODUCT IS REQUIRED."),
  locationId: z.string(),
  sourceLocationId: z.string(),
  destinationLocationId: z.string(),
  destinationWarehouseId: z.string(),
  // Format only here; positivity is type-dependent (counted qty may be 0).
  quantity: quantityField("QUANTITY", true),
  unitCost: z.string(),
  // Lot/serial capture for receipts of tracked products (feature 08).
  // Required-ness depends on the chosen product's tracking flags, so the
  // entry screen checks it there; the server re-validates (P2I-29/31).
  lotNumber: z.string().max(100, "LOT NUMBER MUST BE 100 CHARACTERS OR FEWER."),
  serialNumber: z
    .string()
    .max(100, "SERIAL NUMBER MUST BE 100 CHARACTERS OR FEWER."),
  expiryDate: z.string(),
});

export type MovementLineFormValues = z.infer<typeof movementLineSchema>;

export const movementFormSchema = z
  .object({
    movementType: z.enum(["IN", "OUT", "MOVE", "ADJUST", "TRANSFER"], {
      message: "MOVEMENT TYPE IS REQUIRED.",
    }),
    warehouseId: z.string().min(1, "WAREHOUSE IS REQUIRED."),
    reason: z.string().trim().max(255, "REASON MUST BE 255 CHARACTERS OR FEWER."),
    capacityOverride: z.boolean(),
    lines: z.array(movementLineSchema).min(1, "AT LEAST ONE LINE IS REQUIRED."),
  })
  .superRefine((values, ctx) => {
    if (values.movementType === "ADJUST" && values.reason.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "REASON IS REQUIRED FOR AN ADJUSTMENT.",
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
          message: `LINE ${index + 1}: QUANTITY MUST BE GREATER THAN ZERO.`,
        });
      }
      if (values.movementType === "IN") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: `LINE ${index + 1}: LOCATION IS REQUIRED.`,
          });
        }
        const cost = line.unitCost.trim();
        if (!cost) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: `LINE ${index + 1}: UNIT COST IS REQUIRED FOR A RECEIPT.`,
          });
        } else if (!isValidUnitCost(cost)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "unitCost"],
            message: `LINE ${index + 1}: UNIT COST MUST BE A NUMBER OF 0 OR MORE.`,
          });
        }
      }
      if (values.movementType === "OUT" && !line.locationId) {
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "locationId"],
          message: `LINE ${index + 1}: LOCATION IS REQUIRED.`,
        });
      }
      if (values.movementType === "ADJUST") {
        if (!line.locationId) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "locationId"],
            message: `LINE ${index + 1}: LOCATION IS REQUIRED.`,
          });
        }
        if (!isCountedQuantity(line.quantity)) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "quantity"],
            message: `LINE ${index + 1}: COUNTED QUANTITY MUST BE A NUMBER OF 0 OR MORE.`,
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
            message: `LINE ${index + 1}: SOURCE AND DESTINATION LOCATIONS ARE REQUIRED.`,
          });
        } else if (
          line.sourceLocationId === line.destinationLocationId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationLocationId"],
            message: `LINE ${index + 1}: SOURCE AND DESTINATION MUST DIFFER.`,
          });
        }
        if (
          values.movementType === "TRANSFER" &&
          !line.destinationWarehouseId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["lines", index, "destinationWarehouseId"],
            message: `LINE ${index + 1}: DESTINATION WAREHOUSE IS REQUIRED.`,
          });
        }
      }
    });
  });

export type MovementFormValues = z.infer<typeof movementFormSchema>;
