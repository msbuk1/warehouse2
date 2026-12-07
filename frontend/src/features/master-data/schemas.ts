import { z } from "zod";

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^-?\d+$/;

function requiredDecimal(label: string, options: { min?: number; gt?: number } = {}) {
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
    category: z
      .string()
      .trim()
      .max(50, "CATEGORY MUST BE 50 CHARACTERS OR FEWER."),
    uomId: z.string().min(1, "BASE UOM IS REQUIRED."),
    retailPrice: requiredDecimal("RETAIL PRICE", { min: 0 }),
    leadTimeDays: positiveInteger("LEAD TIME"),
    unitWeightKg: requiredDecimal("UNIT WEIGHT", { min: 0 }),
    unitVolumeM3: requiredDecimal("UNIT VOLUME", { min: 0 }),
    lotTracked: z.boolean(),
    lotPolicy: z.enum(["", "FEFO", "FIFO"]),
    serialTracked: z.boolean(),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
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
  isActive: z.boolean(),
});

export type WarehouseFormValues = z.infer<typeof warehouseSchema>;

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
  isVirtual: z.boolean(),
  isActive: z.boolean(),
});

export type LocationFormValues = z.infer<typeof locationSchema>;
