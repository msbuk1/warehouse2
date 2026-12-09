import { z } from "zod";

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^-?\d+$/;

function requiredDecimal(
  label: string,
  options: { min?: number; gt?: number; maxDecimals?: number } = {},
) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: `${label} MUST BE A NUMBER.` });
      return;
    }
    if (
      options.maxDecimals !== undefined &&
      decimalPlaces(text) > options.maxDecimals
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST HAVE AT MOST ${options.maxDecimals} DECIMAL PLACES.`,
      });
      return;
    }
    const numeric = Number(text);
    if (options.min !== undefined && numeric < options.min) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE AT LEAST ${options.min}.`,
      });
    }
    if (options.gt !== undefined && numeric <= options.gt) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE GREATER THAN ${options.gt}.`,
      });
    }
  });
}

/** True for a plain decimal string strictly greater than zero (no float parse). */
function isPositiveDecimalString(text: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(text) && /[1-9]/.test(text) && !text.startsWith("-");
}

function decimalPlaces(text: string): number {
  const point = text.indexOf(".");
  return point === -1 ? 0 : text.length - point - 1;
}

function parsedDecimal(text: string, maxDecimals: number): number | null {
  const trimmed = text.trim();
  if (!DECIMAL_PATTERN.test(trimmed) || decimalPlaces(trimmed) > maxDecimals) {
    return null;
  }
  return Number(trimmed);
}

function optionalDecimal(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: `${label} MUST BE A NUMBER.` });
      return;
    }
    if (Number(text) < 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST NOT BE NEGATIVE.`,
      });
    }
  });
}

function positiveInteger(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!INTEGER_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A WHOLE NUMBER.`,
      });
      return;
    }
    if (Number(text) <= 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE GREATER THAN ZERO.`,
      });
    }
  });
}

const precision = z
  .string()
  .refine(
    (value) => ["0", "1", "2", "3", "4"].includes(value),
    "PRECISION MUST BE BETWEEN 0 AND 4.",
  );

export const productSchema = z
  .object({
    sku: z
      .string()
      .trim()
      .min(1, "SKU IS REQUIRED.")
      .max(40, "SKU MUST BE 40 CHARACTERS OR FEWER."),
    description: z
      .string()
      .trim()
      .min(1, "DESCRIPTION IS REQUIRED.")
      .max(200, "DESCRIPTION MUST BE 200 CHARACTERS OR FEWER."),
    categoryId: z.string().min(1, "CATEGORY IS REQUIRED."),
    typeId: z.string().min(1, "TYPE IS REQUIRED."),
    uomId: z.string().min(1, "BASE UOM IS REQUIRED."),
    retailPrice: requiredDecimal("RETAIL PRICE", { min: 0 }),
    leadTimeDays: positiveInteger("LEAD TIME"),
    netWeightKg: requiredDecimal("NET WEIGHT", { min: 0, maxDecimals: 3 }),
    grossWeightKg: requiredDecimal("GROSS WEIGHT", { min: 0, maxDecimals: 3 }),
    unitVolumeM3: requiredDecimal("UNIT VOLUME", { min: 0, maxDecimals: 3 }),
    lotTracked: z.boolean(),
    lotPolicy: z.enum(["", "FEFO", "FIFO"]),
    serialTracked: z.boolean(),
    // Amendment: optional sales UoM + conversion, required together, > 0.
    salesUomId: z.string(),
    salesUomConversion: z.string(),
    vatCodeId: z.string(),
    expiryTracked: z.boolean(),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const net = parsedDecimal(values.netWeightKg, 3);
    const gross = parsedDecimal(values.grossWeightKg, 3);
    if (net !== null && gross !== null && gross < net) {
      ctx.addIssue({
        code: "custom",
        path: ["grossWeightKg"],
        message: "GROSS WEIGHT MUST BE GREATER THAN OR EQUAL TO NET WEIGHT.",
      });
    }
    if (values.lotTracked && !values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: "A LOT POLICY IS REQUIRED FOR A LOT-TRACKED PRODUCT.",
      });
    }
    if (!values.lotTracked && values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: "A LOT POLICY IS ONLY ALLOWED ON A LOT-TRACKED PRODUCT.",
      });
    }
    if (values.lotTracked && values.serialTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["serialTracked"],
        message:
          "A PRODUCT CANNOT BE BOTH LOT-TRACKED AND SERIAL-TRACKED.",
      });
    }
    // Amendment: sales UoM and its conversion are required together.
    const conversion = values.salesUomConversion.trim();
    if (values.salesUomId && !conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: "A SALES UOM CONVERSION IS REQUIRED WHEN A SALES UOM IS SET.",
      });
    }
    if (!values.salesUomId && conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: "A SALES UOM CONVERSION REQUIRES A SALES UOM.",
      });
    }
    if (conversion) {
      if (!DECIMAL_PATTERN.test(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "SALES UOM CONVERSION MUST BE A NUMBER.",
        });
      } else if (decimalPlaces(conversion) > 4) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "SALES UOM CONVERSION MUST HAVE AT MOST 4 DECIMAL PLACES.",
        });
      } else if (!isPositiveDecimalString(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "SALES UOM CONVERSION MUST BE GREATER THAN ZERO.",
        });
      }
    }
    // Amendment: expiry tracking requires lot tracking (P2I-29).
    if (values.expiryTracked && !values.lotTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["expiryTracked"],
        message: "EXPIRY TRACKING REQUIRES LOT TRACKING.",
      });
    }
  });

export type ProductFormValues = z.infer<typeof productSchema>;

export const uomSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, "CODE IS REQUIRED.")
      .max(20, "CODE MUST BE 20 CHARACTERS OR FEWER."),
    description: z
      .string()
      .trim()
      .min(1, "DESCRIPTION IS REQUIRED.")
      .max(200, "DESCRIPTION MUST BE 200 CHARACTERS OR FEWER."),
    precision,
    baseUomId: z.string(),
    conversionFactor: optionalDecimal("CONVERSION FACTOR"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const factor = values.conversionFactor.trim();
    if (values.baseUomId && !factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "A CONVERSION FACTOR IS REQUIRED WHEN A BASE UOM IS SET.",
      });
    }
    if (!values.baseUomId && factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "A CONVERSION FACTOR REQUIRES A BASE UOM.",
      });
    }
    if (values.baseUomId && factor && Number(factor) <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "CONVERSION FACTOR MUST BE GREATER THAN ZERO.",
      });
    }
  });

export type UomFormValues = z.infer<typeof uomSchema>;

export const warehouseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(30, "CODE MUST BE 30 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  // Amendment: optional postal address text (X-33).
  address: z.string().trim().max(1000, "ADDRESS MUST BE 1000 CHARACTERS OR FEWER."),
  isActive: z.boolean(),
});

export type WarehouseFormValues = z.infer<typeof warehouseSchema>;

export const productCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(10, "CODE MUST BE 10 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  description: z
    .string()
    .trim()
    .max(200, "DESCRIPTION MUST BE 200 CHARACTERS OR FEWER."),
  isActive: z.boolean(),
});

export type ProductCategoryFormValues = z.infer<typeof productCategorySchema>;

export const productTypeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(20, "CODE MUST BE 20 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  requiresRefrigeration: z.boolean(),
  isActive: z.boolean(),
});

export type ProductTypeFormValues = z.infer<typeof productTypeSchema>;

export const locationSchema = z.object({
  warehouseId: z.string().min(1, "WAREHOUSE IS REQUIRED."),
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(30, "CODE MUST BE 30 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  zone: z.string().trim().max(20, "ZONE MUST BE 20 CHARACTERS OR FEWER."),
  rack: z.string().trim().max(20, "RACK MUST BE 20 CHARACTERS OR FEWER."),
  shelf: z.string().trim().max(20, "SHELF MUST BE 20 CHARACTERS OR FEWER."),
  capacityWeightKg: optionalDecimal("CAPACITY WEIGHT"),
  capacityVolumeM3: optionalDecimal("CAPACITY VOLUME"),
  // Amendment: location type drives the derived virtual/sellable flag.
  locationType: z.enum(
    ["STANDARD", "BULK", "PICKING", "STAGING", "DAMAGED", "QC_HOLD", "IN_TRANSIT"],
    { message: "LOCATION TYPE IS REQUIRED." },
  ),
  isActive: z.boolean(),
});

export type LocationFormValues = z.infer<typeof locationSchema>;

/** Amendment: barcode sub-list add form. */
export const barcodeSchema = z.object({
  barcode: z
    .string()
    .trim()
    .min(1, "BARCODE IS REQUIRED.")
    .max(100, "BARCODE MUST BE 100 CHARACTERS OR FEWER."),
  uomId: z.string(),
  isPrimary: z.boolean(),
});

export type BarcodeFormValues = z.infer<typeof barcodeSchema>;

function optionalPositiveDecimal(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!DECIMAL_PATTERN.test(text) || !isPositiveDecimalString(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE GREATER THAN ZERO.`,
      });
    }
  });
}

function optionalWholeNumber(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!INTEGER_PATTERN.test(text) || Number(text) < 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A WHOLE NUMBER OF 0 OR MORE.`,
      });
    }
  });
}

/**
 * Amendment: item-supplier sub-grid add/edit form. Unit cost, MOQ and order
 * multiple are backend Decimal fields, so they stay decimal strings here.
 */
export const itemSupplierSchema = z.object({
  supplierId: z.string().min(1, "SUPPLIER IS REQUIRED."),
  leadTimeDays: optionalWholeNumber("LEAD TIME"),
  unitCost: optionalDecimal("UNIT COST"),
  moq: optionalDecimal("MOQ"),
  orderMultiple: optionalPositiveDecimal("ORDER MULTIPLE"),
  isDefault: z.boolean(),
});

export type ItemSupplierFormValues = z.infer<typeof itemSupplierSchema>;
