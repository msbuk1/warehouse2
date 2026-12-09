import { z } from "zod";

const RATE_PATTERN = /^\d+(\.\d{1,4})?$/;

function rateDecimal(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!RATE_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER WITH AT MOST 4 DECIMAL PLACES.`,
      });
    }
  });
}

export const accountSchema = z.object({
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
  accountType: z.enum(
    ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"],
    { message: "ACCOUNT TYPE IS REQUIRED." },
  ),
  parentId: z.string(),
  // Amendment: optional description text.
  description: z
    .string()
    .trim()
    .max(500, "DESCRIPTION MUST BE 500 CHARACTERS OR FEWER."),
  isHeader: z.boolean(),
  isControl: z.boolean(),
  isActive: z.boolean(),
});

export type AccountFormValues = z.infer<typeof accountSchema>;

export const vatCodeSchema = z.object({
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
  category: z.string().min(1, "CATEGORY IS REQUIRED."),
  outputAccountId: z.string(),
  inputAccountId: z.string(),
  // Amendment: document directions this code applies to (default BOTH).
  appliesTo: z.enum(["SALES", "PURCHASE", "BOTH"], {
    message: "APPLIES TO IS REQUIRED.",
  }),
  isActive: z.boolean(),
});

export type VatCodeFormValues = z.infer<typeof vatCodeSchema>;

export const vatRateSchema = z
  .object({
    ratePct: rateDecimal("RATE %"),
    validFrom: z.string(),
    validTo: z.string(),
  })
  .superRefine((values, ctx) => {
    if (
      values.validFrom &&
      values.validTo &&
      values.validTo < values.validFrom
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "VALID TO MUST NOT BE BEFORE VALID FROM.",
      });
    }
  });

export type VatRateFormValues = z.infer<typeof vatRateSchema>;

/**
 * Feature 06A determination rule form. Dimension fields are shown for every
 * role; the server rejects combinations a role does not allow, verbatim.
 */
export const determinationRuleSchema = z
  .object({
    transactionType: z.enum(
      [
        "GENERIC",
        "GOODS_RECEIPT",
        "SHIPMENT",
        "STOCK_ADJUSTMENT",
        "PURCHASE_INVOICE",
        "SALES_INVOICE",
        "PAYMENT",
        "MANUAL_JOURNAL",
      ],
      { message: "TRANSACTION TYPE IS REQUIRED." },
    ),
    role: z.enum(
      [
        "INVENTORY",
        "COGS",
        "SALES_REVENUE",
        "SALES_RETURNS",
        "PURCHASE_EXPENSE",
        "PURCHASE_RETURNS",
        "GRNI",
        "PURCHASE_PRICE_VARIANCE",
        "STOCK_ADJUSTMENT_EXPENSE",
        "AR_CONTROL",
        "AP_CONTROL",
        "VAT_OUTPUT",
        "VAT_INPUT",
        "VAT_CLEARING",
        "YEAR_END_CLEARING",
        "BANK_CHARGES",
        "INTEREST",
        "WRITE_OFF",
        "FREIGHT_IN",
        "FREIGHT_OUT",
      ],
      { message: "ROLE IS REQUIRED." },
    ),
    accountId: z.string().min(1, "ACCOUNT IS REQUIRED."),
    warehouseId: z.string(),
    productCategoryId: z.string(),
    productId: z.string(),
    supplierId: z.string(),
    customerId: z.string(),
    customerGroupId: z.string(),
    country: z
      .string()
      .trim()
      .transform((value) => value.trim().toUpperCase())
      .pipe(
        z
          .string()
          .max(2, "COUNTRY MUST BE 2 CHARACTERS.")
          .refine(
            (value) => value === "" || /^[A-Z]{2}$/.test(value),
            "COUNTRY MUST BE 2 CHARACTERS.",
          ),
      ),
    priority: z
      .string()
      .trim()
      .refine((value) => /^-?\d+$/.test(value), {
        message: "PRIORITY MUST BE A WHOLE NUMBER.",
      }),
    validFrom: z.string(),
    validTo: z.string(),
    notes: z
      .string()
      .trim()
      .max(500, "NOTES MUST BE 500 CHARACTERS OR FEWER."),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.validFrom && values.validTo && values.validTo < values.validFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "VALID TO MUST NOT BE BEFORE VALID FROM.",
      });
    }
  });

export type DeterminationRuleFormValues = z.infer<
  typeof determinationRuleSchema
>;

/** Feature 06D dimension registry form (DIM-01, DIM-03). */
export const dimensionSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(50, "CODE MUST BE 50 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  requiredFor: z.enum(["NONE", "PL_ONLY", "ALL"], {
    message: "REQUIRED FOR IS REQUIRED.",
  }),
  defaultValueId: z.string(),
  isActive: z.boolean(),
});

export type DimensionFormValues = z.infer<typeof dimensionSchema>;

/** Feature 06D dimension value form (DIM-01): code immutable on edit. */
export const dimensionValueSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "CODE IS REQUIRED.")
    .max(50, "CODE MUST BE 50 CHARACTERS OR FEWER."),
  name: z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
  isActive: z.boolean(),
});

export type DimensionValueFormValues = z.infer<typeof dimensionValueSchema>;
