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
    .min(1, "CODE IS REQUIRED.")
    .max(max, `CODE MUST BE ${max} CHARACTERS OR FEWER.`);
}

function nameField() {
  return z
    .string()
    .trim()
    .min(1, "NAME IS REQUIRED.")
    .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER.");
}

function currencyField() {
  return z
    .string()
    .trim()
    .min(1, "CURRENCY IS REQUIRED.")
    .max(3, "CURRENCY MUST BE 3 CHARACTERS OR FEWER.");
}

function optionalEmail(label: string) {
  return z.string().trim().max(254, `${label} MUST BE 254 CHARACTERS OR FEWER.`).superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !EMAIL_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: "EMAIL MUST BE A VALID EMAIL ADDRESS." });
    }
  });
}

function optionalText(label: string, max: number) {
  return z.string().trim().max(max, `${label} MUST BE ${max} CHARACTERS OR FEWER.`);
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
        .max(2, "COUNTRY CODE MUST BE 2 CHARACTERS.")
        .refine(
          (value) => value === "" || /^[A-Z]{2}$/.test(value),
          "COUNTRY CODE MUST BE 2 CHARACTERS.",
        ),
    );
}

/** Amendment: structured postal address block shared by supplier/customer. */
const postalAddressFields = {
  addressLine1: optionalText("ADDRESS LINE 1", 200),
  addressLine2: optionalText("ADDRESS LINE 2", 200),
  city: optionalText("CITY", 100),
  county: optionalText("COUNTY", 100),
  postcode: optionalText("POSTCODE", 20),
  countryCode: countryCodeField(),
};

function creditLimitField() {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) {
      ctx.addIssue({ code: "custom", message: "CREDIT LIMIT IS REQUIRED." });
      return;
    }
    if (!UNSIGNED_DECIMAL_PATTERN.test(text)) {
      ctx.addIssue({
        code: "custom",
        message: "CREDIT LIMIT MUST BE A NUMBER OF 0 OR MORE.",
      });
      return;
    }
    const point = text.indexOf(".");
    const places = point === -1 ? 0 : text.length - point - 1;
    if (places > 2) {
      ctx.addIssue({
        code: "custom",
        message: "CREDIT LIMIT MUST HAVE AT MOST 2 DECIMAL PLACES.",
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
      ctx.addIssue({ code: "custom", message: `${label} MUST BE A WHOLE NUMBER.` });
      return;
    }
    if (BigInt(text) <= 0n) {
      ctx.addIssue({ code: "custom", message: `${label} MUST BE GREATER THAN ZERO.` });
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
        message: `${label} MUST BE A WHOLE NUMBER OF 0 OR MORE.`,
      });
    }
  });
}

function optionalDate(label: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (text && !DATE_PATTERN.test(text)) {
      ctx.addIssue({ code: "custom", message: `${label} MUST BE A DATE (YYYY-MM-DD).` });
    }
  });
}

export const supplierSchema = z.object({
  code: codeField(30),
  name: nameField(),
  // Feature 13: default company bank account id; "" means none/cleared.
  defaultBankAccountId: z.string(),
  paymentTermId: z.string(),
  vatRegistrationNumber: optionalText("VAT REGISTRATION NUMBER", 50),
  taxStatus: optionalText("TAX STATUS", 50),
  vatCodeId: z.string(),
  currency: currencyField(),
  email: optionalEmail("EMAIL"),
  phone: optionalText("PHONE", 50),
  leadTimeDays: optionalNonNegativeInteger("LEAD TIME"),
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
  creditLimit: creditLimitField(),
  creditHold: z.boolean(),
  currency: currencyField(),
  vatRegistrationNumber: optionalText("VAT REGISTRATION NUMBER", 50),
  taxStatus: optionalText("TAX STATUS", 50),
  vatCodeId: z.string(),
  email: optionalEmail("EMAIL"),
  phone: optionalText("PHONE", 50),
  ...postalAddressFields,
  isActive: z.boolean(),
});

export type CustomerFormValues = z.infer<typeof customerSchema>;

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
    days: positiveInteger("DAYS"),
    validFrom: optionalDate("VALID FROM"),
    validTo: optionalDate("VALID TO"),
    isActive: z.boolean(),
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
  accountName: optionalText("ACCOUNT NAME", 100),
  accountNumber: optionalText("ACCOUNT NUMBER", 64),
  sortCode: optionalText("SORT CODE", 20),
  iban: optionalText("IBAN", 34),
  swiftBic: optionalText("SWIFT/BIC", 20),
});

export type BankDetailsFormValues = z.infer<typeof bankDetailsSchema>;
