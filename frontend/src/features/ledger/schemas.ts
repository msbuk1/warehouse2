import { z } from "zod";

const RATE_PATTERN = /^\d+(\.\d{1,4})?$/;

function rateDecimal(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} is required.` });
      return;
    }
    if (!RATE_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be a number with at most 4 decimal places.`,
      });
    }
  });
}

export const accountSchema = z.object({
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
  accountType: z.enum(
    ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"],
    { message: "Account type is required." },
  ),
  parentId: z.string(),
  // Amendment: optional description text.
  description: z
    .string()
    .trim()
    .max(500, "Description must be 500 characters or fewer."),
  isHeader: z.boolean(),
  isControl: z.boolean(),
  isActive: z.boolean(),
});

export type AccountFormValues = z.infer<typeof accountSchema>;

export const vatCodeSchema = z.object({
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
  category: z.string().min(1, "Category is required."),
  outputAccountId: z.string(),
  inputAccountId: z.string(),
  // Amendment: document directions this code applies to (default BOTH).
  appliesTo: z.enum(["SALES", "PURCHASE", "BOTH"], {
    message: "Applies to is required.",
  }),
  isActive: z.boolean(),
});

export type VatCodeFormValues = z.infer<typeof vatCodeSchema>;

export const vatRateSchema = z
  .object({
    ratePct: rateDecimal("Rate %"),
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
        message: "Valid to must not be before valid from.",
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
      { message: "Transaction type is required." },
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
      { message: "Role is required." },
    ),
    accountId: z.string().min(1, "Account is required."),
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
          .max(2, "Country must be 2 characters.")
          .refine(
            (value) => value === "" || /^[A-Z]{2}$/.test(value),
            "Country must be 2 characters.",
          ),
      ),
    priority: z
      .string()
      .trim()
      .refine((value) => /^-?\d+$/.test(value), {
        message: "Priority must be a whole number.",
      }),
    validFrom: z.string(),
    validTo: z.string(),
    notes: z
      .string()
      .trim()
      .max(500, "Notes must be 500 characters or fewer."),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.validFrom && values.validTo && values.validTo < values.validFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "Valid to must not be before valid from.",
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
    .min(1, "Code is required.")
    .max(50, "Code must be 50 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  requiredFor: z.enum(["NONE", "PL_ONLY", "ALL"], {
    message: "Required for is required.",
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
    .min(1, "Code is required.")
    .max(50, "Code must be 50 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  isActive: z.boolean(),
});

export type DimensionValueFormValues = z.infer<typeof dimensionValueSchema>;
