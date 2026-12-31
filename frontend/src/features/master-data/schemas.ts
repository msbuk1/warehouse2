import { z } from "zod";

import { t } from "@/lib/labels";

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^-?\d+$/;

function requiredDecimal(
  label: string,
  options: { min?: number; gt?: number; maxDecimals?: number } = {},
) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: t("master-data.label-must-be-a-number", "{label} must be a number.", { label }) });
      return;
    }
    if (
      options.maxDecimals !== undefined &&
      decimalPlaces(text) > options.maxDecimals
    ) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "master-data.label-must-have-at-most-max-decimals-decimal",
          "{label} must have at most {maxDecimals} decimal places.",
          { label, maxDecimals: options.maxDecimals },
        ),
      });
      return;
    }
    const numeric = Number(text);
    if (options.min !== undefined && numeric < options.min) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "master-data.label-must-be-at-least-min",
          "{label} must be at least {min}.",
          { label, min: options.min },
        ),
      });
    }
    if (options.gt !== undefined && numeric <= options.gt) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "master-data.label-must-be-greater-than-gt",
          "{label} must be greater than {gt}.",
          { label, gt: options.gt },
        ),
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
      ctx.addIssue({ code: "custom", message: t("master-data.label-must-be-a-number", "{label} must be a number.", { label }) });
      return;
    }
    if (Number(text) < 0) {
      ctx.addIssue({
        code: "custom",
        message: t("master-data.label-must-not-be-negative", "{label} must not be negative.", { label }),
      });
    }
  });
}

function positiveInteger(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!INTEGER_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: t("master-data.label-must-be-a-whole-number", "{label} must be a whole number.", { label }),
      });
      return;
    }
    if (Number(text) <= 0) {
      ctx.addIssue({
        code: "custom",
        message: t("common.label-must-be-greater-than-zero", "{label} must be greater than zero.", { label }),
      });
    }
  });
}

const precision = z
  .string()
  .refine(
    (value) => ["0", "1", "2", "3", "4"].includes(value),
    t("master-data.precision-must-be-between-0-and-4", "Precision must be between 0 and 4."),
  );

export const productSchema = z
  .object({
    sku: z
      .string()
      .trim()
      .min(1, t("master-data.sku-is-required", "SKU is required."))
      .max(40, t("master-data.sku-must-be-40-characters-or-fewer", "SKU must be 40 characters or fewer.")),
    description: z
      .string()
      .trim()
      .min(1, t("master-data.description-is-required", "Description is required."))
      .max(200, t(
        "master-data.description-must-be-200-characters-or-fewer",
        "Description must be 200 characters or fewer.",
      )),
    categoryCode: z.string().min(1, t("common.category-is-required", "Category is required.")),
    typeCode: z.string().min(1, t("master-data.type-is-required", "Type is required.")),
    uomId: z.string().min(1, t("master-data.base-uom-is-required", "Base UOM is required.")),
    retailPrice: requiredDecimal(t("master-data.retail-price", "Retail price"), { min: 0 }),
    leadTimeDays: positiveInteger(t("master-data.lead-time", "Lead time")),
    netWeightKg: requiredDecimal(t("master-data.net-weight", "Net weight"), { min: 0, maxDecimals: 3 }),
    grossWeightKg: requiredDecimal(t("master-data.gross-weight", "Gross weight"), { min: 0, maxDecimals: 3 }),
    unitVolumeM3: requiredDecimal(t("master-data.unit-volume", "Unit volume"), { min: 0, maxDecimals: 3 }),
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
        message: t(
          "master-data.gross-weight-must-be-greater-than-or",
          "Gross weight must be greater than or equal to net weight.",
        ),
      });
    }
    if (values.lotTracked && !values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: t(
          "master-data.a-lot-policy-is-required-for-a",
          "A lot policy is required for a lot-tracked product.",
        ),
      });
    }
    if (!values.lotTracked && values.lotPolicy) {
      ctx.addIssue({
        code: "custom",
        path: ["lotPolicy"],
        message: t(
          "master-data.a-lot-policy-is-only-allowed-on",
          "A lot policy is only allowed on a lot-tracked product.",
        ),
      });
    }
    if (values.lotTracked && values.serialTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["serialTracked"],
        message:
          t(
            "master-data.a-product-cannot-be-both-lot-tracked",
            "A product cannot be both lot-tracked and serial-tracked.",
          ),
      });
    }
    // Amendment: sales UoM and its conversion are required together.
    const conversion = values.salesUomConversion.trim();
    if (values.salesUomId && !conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: t(
          "master-data.a-sales-uom-conversion-is-required-when",
          "A sales UOM conversion is required when a sales UOM is set.",
        ),
      });
    }
    if (!values.salesUomId && conversion) {
      ctx.addIssue({
        code: "custom",
        path: ["salesUomConversion"],
        message: t(
          "master-data.a-sales-uom-conversion-requires-a-sales",
          "A sales UOM conversion requires a sales UOM.",
        ),
      });
    }
    if (conversion) {
      if (!DECIMAL_PATTERN.test(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: t("master-data.sales-uom-conversion-must-be-a-number", "Sales UOM conversion must be a number."),
        });
      } else if (decimalPlaces(conversion) > 4) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: t(
            "master-data.sales-uom-conversion-must-have-at-most",
            "Sales UOM conversion must have at most 4 decimal places.",
          ),
        });
      } else if (!isPositiveDecimalString(conversion)) {
        ctx.addIssue({
          code: "custom",
          path: ["salesUomConversion"],
          message: t(
            "master-data.sales-uom-conversion-must-be-greater-than",
            "Sales UOM conversion must be greater than zero.",
          ),
        });
      }
    }
    // Amendment: expiry tracking requires lot tracking (P2I-29).
    if (values.expiryTracked && !values.lotTracked) {
      ctx.addIssue({
        code: "custom",
        path: ["expiryTracked"],
        message: t("master-data.expiry-tracking-requires-lot-tracking", "Expiry tracking requires lot tracking."),
      });
    }
  });

export type ProductFormValues = z.infer<typeof productSchema>;

export const uomSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, t("common.code-is-required", "Code is required."))
      .max(20, t("master-data.code-must-be-20-characters-or-fewer", "Code must be 20 characters or fewer.")),
    description: z
      .string()
      .trim()
      .min(1, t("master-data.description-is-required", "Description is required."))
      .max(200, t(
        "master-data.description-must-be-200-characters-or-fewer",
        "Description must be 200 characters or fewer.",
      )),
    precision,
    baseUomId: z.string(),
    conversionFactor: optionalDecimal(t("master-data.conversion-factor", "Conversion factor")),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const factor = values.conversionFactor.trim();
    if (values.baseUomId && !factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: t(
          "master-data.a-conversion-factor-is-required-when-a",
          "A conversion factor is required when a base UOM is set.",
        ),
      });
    }
    if (!values.baseUomId && factor) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: t(
          "master-data.a-conversion-factor-requires-a-base-uom",
          "A conversion factor requires a base UOM.",
        ),
      });
    }
    if (values.baseUomId && factor && Number(factor) <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["conversionFactor"],
        message: t(
          "master-data.conversion-factor-must-be-greater-than-zero",
          "Conversion factor must be greater than zero.",
        ),
      });
    }
  });

export type UomFormValues = z.infer<typeof uomSchema>;

export const warehouseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(30, t("common.code-must-be-30-characters-or-fewer", "Code must be 30 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  // Amendment: optional postal address text (X-33).
  address: z.string().trim().max(1000, t(
    "master-data.address-must-be-1000-characters-or-fewer",
    "Address must be 1000 characters or fewer.",
  )),
  goodsInInstructions: z
    .string()
    .trim()
    .max(500, t(
      "master-data.goods-in-instructions-must-be-500-characters",
      "Goods-in instructions must be 500 characters or fewer.",
    )),
  isActive: z.boolean(),
});

export type WarehouseFormValues = z.infer<typeof warehouseSchema>;

export const productCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(10, t("master-data.code-must-be-10-characters-or-fewer", "Code must be 10 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  description: z
    .string()
    .trim()
    .max(200, t(
      "master-data.description-must-be-200-characters-or-fewer",
      "Description must be 200 characters or fewer.",
    )),
  isActive: z.boolean(),
});

export type ProductCategoryFormValues = z.infer<typeof productCategorySchema>;

export const productTypeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(20, t("master-data.code-must-be-20-characters-or-fewer", "Code must be 20 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  requiresRefrigeration: z.boolean(),
  isActive: z.boolean(),
});

export type ProductTypeFormValues = z.infer<typeof productTypeSchema>;

export const locationSchema = z.object({
  warehouseId: z.string().min(1, t("common.warehouse-is-required", "Warehouse is required.")),
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(30, t("common.code-must-be-30-characters-or-fewer", "Code must be 30 characters or fewer.")),
  name: z
    .string()
    .trim()
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  zone: z.string().trim().max(20, t("master-data.zone-must-be-20-characters-or-fewer", "Zone must be 20 characters or fewer.")),
  rack: z.string().trim().max(20, t("master-data.rack-must-be-20-characters-or-fewer", "Rack must be 20 characters or fewer.")),
  shelf: z.string().trim().max(20, t("master-data.shelf-must-be-20-characters-or-fewer", "Shelf must be 20 characters or fewer.")),
  capacityWeightKg: optionalDecimal(t("master-data.capacity-weight", "Capacity weight")),
  capacityVolumeM3: optionalDecimal(t("master-data.capacity-volume", "Capacity volume")),
  // Amendment: location type drives the derived virtual/sellable flag.
  locationType: z.enum(
    ["STANDARD", "BULK", "PICKING", "STAGING", "DAMAGED", "QC_HOLD", "IN_TRANSIT"],
    { message: t("master-data.location-type-is-required", "Location type is required.") },
  ),
  isActive: z.boolean(),
});

export type LocationFormValues = z.infer<typeof locationSchema>;

/** Amendment: barcode sub-list add form. */
export const barcodeSchema = z.object({
  barcode: z
    .string()
    .trim()
    .min(1, t("master-data.barcode-is-required", "Barcode is required."))
    .max(100, t(
      "master-data.barcode-must-be-100-characters-or-fewer",
      "Barcode must be 100 characters or fewer.",
    )),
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
        message: t("common.label-must-be-greater-than-zero", "{label} must be greater than zero.", { label }),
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
        message: t(
          "master-data.label-must-be-a-whole-number-of",
          "{label} must be a whole number of 0 or more.",
          { label },
        ),
      });
    }
  });
}

/**
 * Amendment: item-supplier sub-grid add/edit form. Unit cost, MOQ and order
 * multiple are backend Decimal fields, so they stay decimal strings here.
 */
export const itemSupplierSchema = z.object({
  supplierId: z.string().min(1, t("master-data.supplier-is-required", "Supplier is required.")),
  supplierPartNumber: z
    .string()
    .trim()
    .max(50, t(
      "master-data.supplier-part-number-must-be-50-characters",
      "Supplier part number must be 50 characters or fewer.",
    )),
  leadTimeDays: optionalWholeNumber(t("master-data.lead-time", "Lead time")),
  unitCost: optionalDecimal(t("master-data.agreed-price", "Agreed price")),
  moq: optionalDecimal(t("master-data.moq", "MOQ")),
  orderMultiple: optionalPositiveDecimal(t("common.order-multiple", "Order multiple")),
  isDefault: z.boolean(),
});

export type ItemSupplierFormValues = z.infer<typeof itemSupplierSchema>;
