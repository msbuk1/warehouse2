import { z } from "zod";

import { compareDecimalStrings } from "@/features/ledger/format";

/**
 * Form schemas for feature 14/31 (customer pricing). Quantities and amounts
 * stay decimal strings end to end: the unsigned-decimal pattern enforces
 * sign and range without ever converting through a float.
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
// Price lists / customer price structures (hierarchy editor)
// ---------------------------------------------------------------------------

export interface PriceListBreakFormValue {
  key: string;
  minQty: string;
  unitPrice: string;
}

export interface PriceListProductFormValue {
  key: string;
  productId: string;
  productCode: string;
  productName: string;
  productRrp: string;
  unitPrice: string;
  breaks: PriceListBreakFormValue[];
}

export interface PriceListRangeFormValue {
  key: string;
  validFrom: string;
  validTo: string;
  products: PriceListProductFormValue[];
}

export interface PriceListFormValues {
  name: string;
  customerId: string;
  isActive: boolean;
  ranges: PriceListRangeFormValue[];
}

const priceListBreakFormSchema = z.object({
  key: z.string(),
  minQty: z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: "MIN QTY IS REQUIRED." });
      return;
    }
    if (
      !UNSIGNED_DECIMAL_PATTERN.test(text) ||
      compareDecimalStrings(text, "1") <= 0
    ) {
      ctx.addIssue({
        code: "custom",
        message: "MIN QTY MUST BE GREATER THAN 1.",
      });
    }
  }),
  unitPrice: nonNegativeDecimalField("BREAK UNIT PRICE"),
});

const priceListProductFormSchema = z
  .object({
    key: z.string(),
    productId: z.string().trim().min(1, "PRODUCT IS REQUIRED."),
    productCode: z.string(),
    productName: z.string(),
    productRrp: z.string(),
    unitPrice: nonNegativeDecimalField("BASE PRICE"),
    breaks: z.array(priceListBreakFormSchema),
  })
  .superRefine((values, ctx) => {
    values.breaks.forEach((breakRow, breakIndex) => {
      const text = breakRow.minQty.trim();
      if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
        return;
      }
      const duplicate = values.breaks
        .slice(0, breakIndex)
        .some(
          (previous) =>
            UNSIGNED_DECIMAL_PATTERN.test(previous.minQty.trim()) &&
            compareDecimalStrings(previous.minQty.trim(), text) === 0,
        );
      if (duplicate) {
        ctx.addIssue({
          code: "custom",
          path: ["breaks", breakIndex, "minQty"],
          message: "DUPLICATE MIN QTY BREAK.",
        });
      }
    });
  });

const priceListRangeFormSchema = z
  .object({
    key: z.string(),
    validFrom: optionalDateField("VALID FROM"),
    validTo: optionalDateField("VALID TO"),
    products: z.array(priceListProductFormSchema),
  })
  .superRefine((values, ctx) => {
    const from = values.validFrom.trim();
    const to = values.validTo.trim();
    if (from && to && to < from) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "VALID TO MUST BE ON OR AFTER VALID FROM.",
      });
    }
    const seen = new Set<string>();
    values.products.forEach((product, productIndex) => {
      const productId = product.productId.trim();
      if (!productId) {
        return;
      }
      if (seen.has(productId)) {
        ctx.addIssue({
          code: "custom",
          path: ["products", productIndex, "productId"],
          message: "PRODUCT IS ALREADY IN THIS RANGE.",
        });
      }
      seen.add(productId);
    });
  });

function rangesOverlap(
  first: { from: string | null; to: string | null },
  second: { from: string | null; to: string | null },
): boolean {
  const startsBeforeOtherEnd =
    first.from === null ||
    second.to === null ||
    first.from <= second.to;
  const otherStartsBeforeEnd =
    second.from === null ||
    first.to === null ||
    second.from <= first.to;
  return startsBeforeOtherEnd && otherStartsBeforeEnd;
}

export interface PriceListSchemaOptions {
  requireName: boolean;
  requireCustomer: boolean;
}

export function makePriceListSchema(options: PriceListSchemaOptions) {
  return z
    .object({
      name: z.string(),
      customerId: z.string(),
      isActive: z.boolean(),
      ranges: z.array(priceListRangeFormSchema),
    })
    .superRefine((values, ctx) => {
      const name = values.name.trim();
      if (options.requireName && !name) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: "NAME IS REQUIRED.",
        });
      } else if (name.length > 200) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: "NAME MUST BE 200 CHARACTERS OR FEWER.",
        });
      }
      if (options.requireCustomer && !values.customerId.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["customerId"],
          message: "CUSTOMER IS REQUIRED.",
        });
      }

      const dated = values.ranges.map((range) => {
        const from = range.validFrom.trim();
        const to = range.validTo.trim();
        if (
          (from && !DATE_PATTERN.test(from)) ||
          (to && !DATE_PATTERN.test(to)) ||
          (from && to && to < from)
        ) {
          return null;
        }
        return { from: from || null, to: to || null };
      });
      let overlapAdded = false;
      for (let first = 0; first < dated.length && !overlapAdded; first += 1) {
        const firstRange = dated[first];
        if (!firstRange) {
          continue;
        }
        for (let second = first + 1; second < dated.length; second += 1) {
          const secondRange = dated[second];
          if (secondRange && rangesOverlap(firstRange, secondRange)) {
            ctx.addIssue({
              code: "custom",
              path: ["ranges"],
              message: "EFFECTIVE RANGES MUST NOT OVERLAP.",
            });
            overlapAdded = true;
            break;
          }
        }
      }
    });
}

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
