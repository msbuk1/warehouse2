import { z } from "zod";

/**
 * Form schemas for feature 05. Code/name lengths mirror the master-data
 * pattern (warehouse/product-category). Money (credit limit) stays a decimal
 * string end to end: the unsigned-decimal pattern enforces >= 0 without ever
 * converting through a float. Days are validated as whole-number strings.
 */

const UNSIGNED_DECIMAL_PATTERN = /^\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^\d+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function codeField(max: number) {
  return z
    .string()
    .trim()
    .min(1, "Code is required.")
    .max(max, `Code must be ${max} characters or fewer.`);
}

function nameField() {
  return z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer.");
}

function currencyField() {
  return z
    .string()
    .trim()
    .min(1, "Currency is required.")
    .max(3, "Currency must be 3 characters or fewer.");
}

function optionalEmail(label: string) {
  return z.string().trim().max(254, `${label} must be 254 characters or fewer.`).superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !EMAIL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: "Email must be a valid email address." });
    }
  });
}

function optionalText(label: string, max: number) {
  return z.string().trim().max(max, `${label} must be ${max} characters or fewer.`);
}

/**
 * Amendment: ISO 3166-1 alpha-2 country code (e.g. GB), upper-cased.
 * Exactly two letters when a code is present, mirroring the backend.
 */
function countryCodeField() {
  return z
    .string()
    .trim()
    .transform((value) => value.trim().toUpperCase())
    .pipe(
      z
        .string()
        .max(2, "Country code must be 2 characters.")
        .refine(
          (value) => value === "" || /^[A-Z]{2}$/.test(value),
          "Country code must be 2 characters.",
        ),
    );
}

/** Amendment: structured postal address block shared by supplier/customer. */
const postalAddressFields = {
  addressLine1: optionalText("Address line 1", 200),
  addressLine2: optionalText("Address line 2", 200),
  city: optionalText("City", 100),
  county: optionalText("County", 100),
  postcode: optionalText("Postcode", 20),
  countryCode: countryCodeField(),
};

function creditLimitField() {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: "Credit limit is required." });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: "Credit limit must be a number of 0 or more.",
      });
      return;
    }
    const point = text.indexOf(".");
    const places = point === -1 ? 0 : text.length - point - 1;
    if (places > 2) {
      ctx.addIssue({
        code: "custom",
        message: "Credit limit must have at most 2 decimal places.",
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
      ctx.addIssue({ code: "custom", message: `${label} must be a whole number.` });
      return;
    }
    if (BigInt(text) <= 0n) {
      ctx.addIssue({ code: "custom", message: `${label} must be greater than zero.` });
    }
  });
}

function optionalNonNegativeInteger(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      return;
    }
    if (!INTEGER_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be a whole number of 0 or more.`,
      });
    }
  });
}

function optionalDate(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !DATE_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: `${label} must be a date (YYYY-MM-DD).` });
    }
  });
}

/** SIT-06: a rule picked from the list and its named place. */
export const incotermSchema = z.object({
  incoterm_code: z.string().nullable(),
  incoterm_version: z.string().nullable(),
  incoterm_location: z.string().nullable(),
});

export const supplierSchema = z.object({
  code: codeField(30),
  name: nameField(),
  // Feature 13: default company bank account id; "" means none/cleared.
  defaultBankAccountId: z.string(),
  paymentTermId: z.string(),
  vatRegistrationNumber: optionalText("VAT registration number", 50),
  taxStatus: optionalText("Tax status", 50),
  vatCodeId: z.string(),
  currency: currencyField(),
  email: optionalEmail("Email"),
  phone: optionalText("Phone", 50),
  leadTimeDays: optionalNonNegativeInteger("Lead time"),
  incoterm: incotermSchema,
  ...postalAddressFields,
  isActive: z.boolean(),
});

export type SupplierFormValues = z.infer<typeof supplierSchema>;

export const customerSchema = z.object({
  code: codeField(30),
  name: nameField(),
  // Feature 13: default company bank account id; "" means none/cleared.
  defaultBankAccountId: z.string(),
  paymentTermId: z.string(),
  customerGroupId: z.string(),
  fulfilmentMethodId: z.string(),
  creditLimit: creditLimitField(),
  currency: currencyField(),
  vatRegistrationNumber: optionalText("VAT registration number", 50),
  taxStatus: optionalText("Tax status", 50),
  vatCodeId: z.string(),
  email: optionalEmail("Email"),
  phone: optionalText("Phone", 50),
  ...postalAddressFields,
  isActive: z.boolean(),
});

export type CustomerFormValues = z.infer<typeof customerSchema>;

/** Feature 39: line 1 is needed unless the address is the same as billing. */
export const deliveryAddressSchema = z
  .object({
    code: codeField(30),
    name: z
      .string()
      .trim()
      .min(1, "Name is required.")
      .max(200, "Name must be 200 characters or fewer."),
    sameAsBilling: z.boolean(),
    isDefault: z.boolean(),
    isActive: z.boolean(),
    ...postalAddressFields,
  })
  .superRefine((values, ctx) => {
    if (!values.sameAsBilling && !values.addressLine1) {
      ctx.addIssue({
        code: "custom",
        path: ["addressLine1"],
        message: "Address line 1 is required unless it is the same as billing.",
      });
    }
    if (values.isDefault && !values.isActive) {
      ctx.addIssue({
        code: "custom",
        path: ["isActive"],
        message:
          "The default address must stay active. Make another address the default first.",
      });
    }
  });

export type DeliveryAddressFormValues = z.infer<typeof deliveryAddressSchema>;

export const customerGroupSchema = z.object({
  code: codeField(20),
  name: nameField(),
  // Feature 14: default price list id; "" means none selected.
  defaultPriceListId: z.string(),
  isActive: z.boolean(),
});

export type CustomerGroupFormValues = z.infer<typeof customerGroupSchema>;

export const paymentTermSchema = z
  .object({
    code: codeField(20),
    name: nameField(),
    days: positiveInteger("Days"),
    validFrom: optionalDate("Valid from"),
    validTo: optionalDate("Valid to"),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const from = values.validFrom.trim();
    const to = values.validTo.trim();
    if (from && to && to < from) {
      ctx.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "Valid to must be on or after valid from.",
      });
    }
  });

export type PaymentTermFormValues = z.infer<typeof paymentTermSchema>;

/** Amendment: payment method master, patterned on payment terms. */
export const paymentMethodSchema = z.object({
  code: codeField(30),
  name: nameField(),
  isActive: z.boolean(),
});

export type PaymentMethodFormValues = z.infer<typeof paymentMethodSchema>;

export const bankDetailsSchema = z.object({
  accountName: optionalText("Account name", 100),
  accountNumber: optionalText("Account number", 64),
  sortCode: optionalText("Sort code", 20),
  iban: optionalText("IBAN", 34),
  swiftBic: optionalText("Swift/BIC", 20),
});

export type BankDetailsFormValues = z.infer<typeof bankDetailsSchema>;
