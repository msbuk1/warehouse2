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
      ctx.addIssue({ code: "custom", message: `${label} is required.` });
      return;
    }
    if (!DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: `${label} must be a number.` });
      return;
    }
    if (
      options.maxDecimals !== undefined &&
      decimalPlaces(text) > options.maxDecimals
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must have at most ${options.maxDecimals} decimal places.`,
      });
      return;
    }
    const numeric = Number(text);
    if (options.min !== undefined && numeric < options.min) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be at least ${options.min}.`,
      });
    }
    if (options.gt !== undefined && numeric <= options.gt) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be greater than ${options.gt}.`,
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
      ctx.addIssue({ code: "custom", message: `${label} must be a number.` });
      return;
    }
    if (Number(text) < 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must not be negative.`,
      });
    }
  });
}

function positiveInteger(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} is required.` });
      return;
    }
    if (!INTEGER_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be a whole number.`,
      });
      return;
    }
    if (Number(text) <= 0) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be greater than zero.`,
      });
    }
  });
}

const precision = z
  .string()
  .refine(
    (value) => ["0", "1", "2", "3", "4"].includes(value),
    "Precision must be between 0 and 4.",
  );

export const productSchema = z
  .object({
    sku: z
      .string()
      .trim()
      .min(1, "SKU is required.")
      .max(40, "SKU must be 40 characters or fewer."),
    description: z
      .string()
      .trim()
      .min(1, "Description is required.")
      .max(200, "Description must be 200 characters or fewer."),
    categoryId: z.string().min(1, "Category is required."),
    typeId: z.string().min(1, "Type is required."),
    uomId: z.string().min(1, "Base UOM is required."),
    retailPrice: requiredDecimal("Retail price", { min: 0 }),
    leadTimeDays: positiveInteger("Lead time"),
    netWeightKg: requiredDecimal("Net weight", { min: 0, maxDecimals: 3 }),
    grossWeightKg: requiredDecimal("Gross weight", { min: 0, maxDecimals: 3 }),
    unitVolumeM3: requiredDecimal("Unit volume", { min: 0, maxDecimals: 3 }),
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
        message: "Gross weight must be greater than or equal to net weight.",
      });
    }
    if (values.lotTracked && !values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: "A lot policy is required for a lot-tracked product.",
      });
    }
    if (!values.lotTracked && values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: "A lot policy is only allowed on a lot-tracked product.",
      });
    }
    if (values.lotTracked && values.serialTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["serialTracked"],
        message:
          "A product cannot be both lot-tracked and serial-tracked.",
      });
    }
    // Amendment: sales UoM and its conversion are required together.
    const conversion = values.salesUomConversion.trim();
    if (values.salesUomId && !conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: "A sales UOM conversion is required when a sales UOM is set.",
      });
    }
    if (!values.salesUomId && conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: "A sales UOM conversion requires a sales UOM.",
      });
    }
    if (conversion) {
      if (!DECIMAL_PATTERN.test(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "Sales UOM conversion must be a number.",
        });
      } else if (decimalPlaces(conversion) > 4) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "Sales UOM conversion must have at most 4 decimal places.",
        });
      } else if (!isPositiveDecimalString(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: "Sales UOM conversion must be greater than zero.",
        });
      }
    }
    // Amendment: expiry tracking requires lot tracking (P2I-29).
    if (values.expiryTracked && !values.lotTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["expiryTracked"],
        message: "Expiry tracking requires lot tracking.",
      });
    }
  });

export type ProductFormValues = z.infer<typeof productSchema>;

export const uomSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, "Code is required.")
      .max(20, "Code must be 20 characters or fewer."),
    description: z
      .string()
      .trim()
      .min(1, "Description is required.")
      .max(200, "Description must be 200 characters or fewer."),
    precision,
    baseUomId: z.string(),
    conversionFactor: optionalDecimal("Conversion factor"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const factor = values.conversionFactor.trim();
    if (values.baseUomId && !factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "A conversion factor is required when a base UOM is set.",
      });
    }
    if (!values.baseUomId && factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "A conversion factor requires a base UOM.",
      });
    }
    if (values.baseUomId && factor && Number(factor) <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: "Conversion factor must be greater than zero.",
      });
    }
  });

export type UomFormValues = z.infer<typeof uomSchema>;

export const warehouseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Code is required.")
    .max(30, "Code must be 30 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  // Amendment: optional postal address text (X-33).
  address: z.string().trim().max(1000, "Address must be 1000 characters or fewer."),
  goodsInInstructions: z
    .string()
    .trim()
    .max(500, "Goods-in instructions must be 500 characters or fewer."),
  isActive: z.boolean(),
});

export type WarehouseFormValues = z.infer<typeof warehouseSchema>;

export const productCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Code is required.")
    .max(10, "Code must be 10 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  description: z
    .string()
    .trim()
    .max(200, "Description must be 200 characters or fewer."),
  isActive: z.boolean(),
});

export type ProductCategoryFormValues = z.infer<typeof productCategorySchema>;

export const productTypeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Code is required.")
    .max(20, "Code must be 20 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  requiresRefrigeration: z.boolean(),
  isActive: z.boolean(),
});

export type ProductTypeFormValues = z.infer<typeof productTypeSchema>;

export const locationSchema = z.object({
  warehouseId: z.string().min(1, "Warehouse is required."),
  code: z
    .string()
    .trim()
    .min(1, "Code is required.")
    .max(30, "Code must be 30 characters or fewer."),
  name: z
    .string()
    .trim()
    .max(100, "Name must be 100 characters or fewer."),
  zone: z.string().trim().max(20, "Zone must be 20 characters or fewer."),
  rack: z.string().trim().max(20, "Rack must be 20 characters or fewer."),
  shelf: z.string().trim().max(20, "Shelf must be 20 characters or fewer."),
  capacityWeightKg: optionalDecimal("Capacity weight"),
  capacityVolumeM3: optionalDecimal("Capacity volume"),
  // Amendment: location type drives the derived virtual/sellable flag.
  locationType: z.enum(
    ["STANDARD", "BULK", "PICKING", "STAGING", "DAMAGED", "QC_HOLD", "IN_TRANSIT"],
    { message: "Location type is required." },
  ),
  isActive: z.boolean(),
});

export type LocationFormValues = z.infer<typeof locationSchema>;

/** Amendment: barcode sub-list add form. */
export const barcodeSchema = z.object({
  barcode: z
    .string()
    .trim()
    .min(1, "Barcode is required.")
    .max(100, "Barcode must be 100 characters or fewer."),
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
        message: `${label} must be greater than zero.`,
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
        message: `${label} must be a whole number of 0 or more.`,
      });
    }
  });
}

/**
 * Amendment: item-supplier sub-grid add/edit form. Unit cost, MOQ and order
 * multiple are backend Decimal fields, so they stay decimal strings here.
 */
export const itemSupplierSchema = z.object({
  supplierId: z.string().min(1, "Supplier is required."),
  supplierPartNumber: z
    .string()
    .trim()
    .max(50, "Supplier part number must be 50 characters or fewer."),
  leadTimeDays: optionalWholeNumber("Lead time"),
  unitCost: optionalDecimal("Agreed price"),
  moq: optionalDecimal("MOQ"),
  orderMultiple: optionalPositiveDecimal("Order multiple"),
  isDefault: z.boolean(),
});

export type ItemSupplierFormValues = z.infer<typeof itemSupplierSchema>;
