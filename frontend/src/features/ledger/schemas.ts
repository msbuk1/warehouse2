import { z } from "zod";

import { t } from "@/lib/labels";

const RATE_PATTERN = /^\d+(\.\d{1,4})?$/;

function rateDecimal(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!RATE_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "ledger.label-must-be-a-number-with-at",
          "{label} must be a number with at most 4 decimal places.",
          { label },
        ),
      });
    }
  });
}

export const accountSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(20, t("ledger.code-must-be-20-characters-or-fewer", "Code must be 20 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  accountType: z.enum(
    ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"],
    { message: t("ledger.account-type-is-required", "Account type is required.") },
  ),
  parentId: z.string(),
  // Amendment: optional description text.
  description: z
    .string()
    .trim()
    .max(500, t(
      "ledger.description-must-be-500-characters-or-fewer",
      "Description must be 500 characters or fewer.",
    )),
  isHeader: z.boolean(),
  isControl: z.boolean(),
  isActive: z.boolean(),
});

export type AccountFormValues = z.infer<typeof accountSchema>;

export const vatCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(20, t("ledger.code-must-be-20-characters-or-fewer", "Code must be 20 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  category: z.string().min(1, t("common.category-is-required", "Category is required.")),
  outputAccountId: z.string(),
  inputAccountId: z.string(),
  // Amendment: document directions this code applies to (default BOTH).
  appliesTo: z.enum(["SALES", "PURCHASE", "BOTH"], {
    message: t("ledger.applies-to-is-required", "Applies to is required."),
  }),
  isActive: z.boolean(),
});

export type VatCodeFormValues = z.infer<typeof vatCodeSchema>;

export const vatRateSchema = z
  .object({
    ratePct: rateDecimal(t("ledger.rate", "Rate %")),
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
        message: t("ledger.valid-to-must-not-be-before-valid", "Valid to must not be before valid from."),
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
      { message: t("ledger.transaction-type-is-required", "Transaction type is required.") },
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
      { message: t("ledger.role-is-required", "Role is required.") },
    ),
    accountId: z.string().min(1, t("ledger.account-is-required", "Account is required.")),
    warehouseId: z.string(),
    productCategoryCode: z.string(),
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
          .max(2, t("ledger.country-must-be-2-characters", "Country must be 2 characters."))
          .refine(
            (value) => value === "" || /^[A-Z]{2}$/.test(value),
            t("ledger.country-must-be-2-characters", "Country must be 2 characters."),
          ),
      ),
    priority: z
      .string()
      .trim()
      .refine((value) => /^-?\d+$/.test(value), {
        message: t("ledger.priority-must-be-a-whole-number", "Priority must be a whole number."),
      }),
    validFrom: z.string(),
    validTo: z.string(),
    notes: z
      .string()
      .trim()
      .max(500, t("ledger.notes-must-be-500-characters-or-fewer", "Notes must be 500 characters or fewer.")),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.validFrom && values.validTo && values.validTo < values.validFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: t("ledger.valid-to-must-not-be-before-valid", "Valid to must not be before valid from."),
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
    .min(1, t("common.code-is-required", "Code is required."))
    .max(50, t("ledger.code-must-be-50-characters-or-fewer", "Code must be 50 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  requiredFor: z.enum(["NONE", "PL_ONLY", "ALL"], {
    message: t("ledger.required-for-is-required", "Required for is required."),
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
    .min(1, t("common.code-is-required", "Code is required."))
    .max(50, t("ledger.code-must-be-50-characters-or-fewer", "Code must be 50 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
  isActive: z.boolean(),
});

export type DimensionValueFormValues = z.infer<typeof dimensionValueSchema>;
