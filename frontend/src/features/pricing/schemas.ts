import { z } from "zod";

/**
 * Form schemas for feature 14 (customer pricing). Quantities and amounts
 * stay decimal strings end to end: the unsigned-decimal pattern enforces
 * sign and range without ever converting through a float (the > 0 and
 * <= 100 checks below are pure string/BigInt comparisons, mirroring the
 * partners credit-limit validator).
 */

const UNSIGNED_DECIMAL_PATTERN = /^\d+(\.\d+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when an unsigned decimal is not zero (any non-zero digit). */
function isPositiveDecimal(text: string): boolean {
  return /[1-9]/.test(text);
}

/** True when an unsigned decimal is <= 100, compared as scaled integers. */
function isAtMost100(text: string): boolean {
  const [integerRaw, fractionRaw = ""] = text.split(".");
  const integer = BigInt(integerRaw.replace(/^0+(?=\d)/, "") || "0");
  if (integer < 100n) {
    return true;
  }
  if (integer > 100n) {
    return false;
  }
  return !/[1-9]/.test(fractionRaw);
}

export function positiveDecimalField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isPositiveDecimal(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER GREATER THAN ZERO.`,
      });
    }
  });
}

export function nonNegativeDecimalField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER OF 0 OR MORE.`,
      });
    }
  });
}

export function discountPctField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: `${label} IS REQUIRED.` });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isAtMost100(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE BETWEEN 0 AND 100.`,
      });
    }
  });
}

/** Optional decimal override: blank is allowed, otherwise the same rule. */
export function optionalPositiveDecimalField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isPositiveDecimal(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER GREATER THAN ZERO.`,
      });
    }
  });
}

export function optionalNonNegativeDecimalField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A NUMBER OF 0 OR MORE.`,
      });
    }
  });
}

export function optionalDiscountPctField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isAtMost100(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE BETWEEN 0 AND 100.`,
      });
    }
  });
}

export function optionalDateField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !DATE_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} MUST BE A DATE (YYYY-MM-DD).`,
      });
    }
  });
}

function requiredDateField(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} IS REQUIRED.`)
    .refine((value) => DATE_PATTERN.test(value), {
      message: `${label} MUST BE A DATE (YYYY-MM-DD).`,
    });
}

function nameField() {
  return z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER.");
}

function validityRange(
  values: { validFrom: string; validTo: string },
  ctx: z.RefinementCtx,
  path: (string | number)[] = [],
) {
  const from = values.validFrom.trim();
  const to = values.validTo.trim();
  if (from && to && to < from) {
    ctx.addIssue({
      code: "custom",
      path: [...path, "validTo"],
      message: "VALID TO MUST BE ON OR AFTER VALID FROM.",
    });
  }
}

// ---------------------------------------------------------------------------
// Price lists
// ---------------------------------------------------------------------------

export const priceListLineSchema = z
  .object({
    productId: z.string().trim().min(1, "PRODUCT IS REQUIRED."),
    /** Display-only copy of the picked product label; never sent. */
    productDisplay: z.string(),
    minQty: positiveDecimalField("MIN QTY"),
    unitPrice: nonNegativeDecimalField("UNIT PRICE"),
    validFrom: optionalDateField("VALID FROM"),
    validTo: optionalDateField("VALID TO"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => validityRange(values, ctx));

export type PriceListLineFormValues = z.infer<typeof priceListLineSchema>;

export const priceListSchema = z.object({
  name: nameField(),
  validFrom: optionalDateField("VALID FROM"),
  validTo: optionalDateField("VALID TO"),
  isActive: z.boolean(),
  lines: z
    .array(priceListLineSchema)
    .min(1, "AT LEAST ONE PRICE LINE IS REQUIRED."),
}).superRefine((values, ctx) => validityRange(values, ctx));

export type PriceListFormValues = z.infer<typeof priceListSchema>;

// ---------------------------------------------------------------------------
// Customer prices
// ---------------------------------------------------------------------------

export const customerPriceSchema = z
  .object({
    customerId: z.string().trim().min(1, "CUSTOMER IS REQUIRED."),
    /** Display-only copy of the picked customer label; never sent. */
    customerDisplay: z.string(),
    productId: z.string().trim().min(1, "PRODUCT IS REQUIRED."),
    /** Display-only copy of the picked product label; never sent. */
    productDisplay: z.string(),
    minQty: positiveDecimalField("MIN QTY"),
    unitPrice: nonNegativeDecimalField("UNIT PRICE"),
    validFrom: optionalDateField("VALID FROM"),
    validTo: optionalDateField("VALID TO"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => validityRange(values, ctx));

export type CustomerPriceFormValues = z.infer<typeof customerPriceSchema>;

// ---------------------------------------------------------------------------
// Discounts
// ---------------------------------------------------------------------------

export const discountSchema = z
  .object({
    scopeType: z.enum(["PRODUCT", "TYPE", "CATEGORY"], {
      message: "SCOPE IS REQUIRED.",
    }),
    productId: z.string(),
    productDisplay: z.string(),
    productTypeId: z.string(),
    productTypeDisplay: z.string(),
    categoryId: z.string(),
    categoryDisplay: z.string(),
    discountPct: discountPctField("DISCOUNT %"),
    validFrom: optionalDateField("VALID FROM"),
    validTo: optionalDateField("VALID TO"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    validityRange(values, ctx);
    if (values.scopeType === "PRODUCT" && !values.productId.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "PRODUCT IS REQUIRED.",
      });
    }
    if (values.scopeType === "TYPE" && !values.productTypeId.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["productTypeId"],
        message: "PRODUCT TYPE IS REQUIRED.",
      });
    }
    if (values.scopeType === "CATEGORY" && !values.categoryId.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["categoryId"],
        message: "CATEGORY IS REQUIRED.",
      });
    }
  });

export type DiscountFormValues = z.infer<typeof discountSchema>;

// ---------------------------------------------------------------------------
// Pricing preview inputs (shared by the preview panel and feature 15)
// ---------------------------------------------------------------------------

export const pricingPreviewSchema = z.object({
  productId: z.string().trim().min(1, "PRODUCT IS REQUIRED."),
  customerId: z.string(),
  headerPriceListId: z.string(),
  quantity: positiveDecimalField("QUANTITY"),
  documentDate: requiredDateField("DOCUMENT DATE"),
  useOverride: z.boolean(),
  overridePrice: z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: "OVERRIDE PRICE MUST BE A NUMBER OF 0 OR MORE.",
      });
    }
  }),
  overrideDiscountPct: optionalDiscountPctField("OVERRIDE DISCOUNT %"),
});

export type PricingPreviewFormValues = z.infer<typeof pricingPreviewSchema>;
