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
