import { z } from "zod";

import { compareDecimalStrings } from "@/features/ledger/format";
import { t } from "@/lib/labels";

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
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isPositiveDecimal(text)) {
      ctx.addIssue({
        code: "custom",
        message: t(
          "pricing.label-must-be-a-number-greater-than",
          "{label} must be a number greater than zero.",
          { label },
        ),
      });
    }
  });
}

export function nonNegativeDecimalField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: t("pricing.label-must-be-a-number-of-0", "{label} must be a number of 0 or more.", { label }),
      });
    }
  });
}

export function discountPctField(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("common.label-is-required", "{label} is required.", { label }) });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text) || !isAtMost100(text)) {
      ctx.addIssue({
        code: "custom",
        message: t("pricing.label-must-be-between-0-and-100", "{label} must be between 0 and 100.", { label }),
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
        message: t(
          "pricing.label-must-be-a-number-greater-than",
          "{label} must be a number greater than zero.",
          { label },
        ),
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
        message: t("pricing.label-must-be-a-number-of-0", "{label} must be a number of 0 or more.", { label }),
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
        message: t("pricing.label-must-be-between-0-and-100", "{label} must be between 0 and 100.", { label }),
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
        message: t("pricing.label-must-be-a-date-yyyy-mm", "{label} must be a date (YYYY-MM-DD).", { label }),
      });
    }
  });
}

function requiredDateField(label: string) {
  return z
    .string()
    .trim()
    .min(1, t("common.label-is-required", "{label} is required.", { label }))
    .refine((value) => DATE_PATTERN.test(value), {
      message: t("pricing.label-must-be-a-date-yyyy-mm", "{label} must be a date (YYYY-MM-DD).", { label }),
    });
}

export function breakMinQtyField() {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: t("pricing.min-qty-is-required", "Min qty is required.") });
      return;
    }
    if (
      !UNSIGNED_DECIMAL_PATTERN.test(text) ||
      compareDecimalStrings(text, "1") <= 0
    ) {
      ctx.addIssue({
        code: "custom",
        message: t("pricing.min-qty-must-be-greater-than-1", "Min qty must be greater than 1."),
      });
    }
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
      message: t("pricing.valid-to-must-be-on-or-after", "Valid to must be on or after valid from."),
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
  minQty: breakMinQtyField(),
  unitPrice: nonNegativeDecimalField(t("pricing.break-unit-price", "Break unit price")),
});

const priceListProductFormSchema = z
  .object({
    key: z.string(),
    productId: z.string().trim().min(1, t("common.product-is-required", "Product is required.")),
    productCode: z.string(),
    productName: z.string(),
    productRrp: z.string(),
    unitPrice: nonNegativeDecimalField(t("pricing.base-price", "Base price")),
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
          message: t("pricing.duplicate-min-qty-break", "Duplicate min qty break."),
        });
      }
    });
  });

const priceListRangeFormSchema = z
  .object({
    key: z.string(),
    validFrom: optionalDateField(t("common.valid-from", "Valid from")),
    validTo: optionalDateField(t("common.valid-to", "Valid to")),
    products: z.array(priceListProductFormSchema),
  })
  .superRefine((values, ctx) => {
    const from = values.validFrom.trim();
    const to = values.validTo.trim();
    if (from && to && to < from) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: t("pricing.valid-to-must-be-on-or-after", "Valid to must be on or after valid from."),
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
          message: t("pricing.product-is-already-in-this-range", "Product is already in this range."),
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

export function makePriceListDetailsSchema(options: { requireName: boolean }) {
  return z.object({ name: z.string(), isActive: z.boolean() }).superRefine(
    (values, ctx) => {
      const name = values.name.trim();
      if (options.requireName && !name) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: t("common.name-is-required", "Name is required."),
        });
      } else if (name.length > 200) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: t("common.name-must-be-200-characters-or-fewer", "Name must be 200 characters or fewer."),
        });
      }
    },
  );
}

export type PriceListDetailsFormValues = z.infer<
  ReturnType<typeof makePriceListDetailsSchema>
>;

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
          message: t("common.name-is-required", "Name is required."),
        });
      } else if (name.length > 200) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: t("common.name-must-be-200-characters-or-fewer", "Name must be 200 characters or fewer."),
        });
      }
      if (options.requireCustomer && !values.customerId.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["customerId"],
          message: t("pricing.customer-is-required", "Customer is required."),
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
              message: t("pricing.effective-ranges-must-not-overlap", "Effective ranges must not overlap."),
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
      message: t("pricing.scope-is-required", "Scope is required."),
    }),
    productId: z.string(),
    productDisplay: z.string(),
    productTypeCode: z.string(),
    productTypeDisplay: z.string(),
    categoryCode: z.string(),
    categoryDisplay: z.string(),
    discountPct: discountPctField(t("pricing.discount", "Discount %")),
    validFrom: optionalDateField(t("common.valid-from", "Valid from")),
    validTo: optionalDateField(t("common.valid-to", "Valid to")),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    validityRange(values, ctx);
    if (values.scopeType === "PRODUCT" && !values.productId.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: t("common.product-is-required", "Product is required."),
      });
    }
    if (values.scopeType === "TYPE" && !values.productTypeCode.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["productTypeCode"],
        message: t("pricing.product-type-is-required", "Product type is required."),
      });
    }
    if (values.scopeType === "CATEGORY" && !values.categoryCode.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["categoryCode"],
        message: t("common.category-is-required", "Category is required."),
      });
    }
  });

export type DiscountFormValues = z.infer<typeof discountSchema>;

// ---------------------------------------------------------------------------
// Pricing preview inputs (shared by the preview panel and feature 15)
// ---------------------------------------------------------------------------

export const pricingPreviewSchema = z.object({
  productId: z.string().trim().min(1, t("common.product-is-required", "Product is required.")),
  customerId: z.string(),
  headerPriceListId: z.string(),
  quantity: positiveDecimalField(t("common.quantity", "Quantity")),
  documentDate: requiredDateField(t("common.document-date", "Document date")),
  useOverride: z.boolean(),
  overridePrice: z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: t("pricing.override-price-must-be-a-number-of", "Override price must be a number of 0 or more."),
      });
    }
  }),
  overrideDiscountPct: optionalDiscountPctField(t("pricing.override-discount", "Override discount %")),
});

export type PricingPreviewFormValues = z.infer<typeof pricingPreviewSchema>;
