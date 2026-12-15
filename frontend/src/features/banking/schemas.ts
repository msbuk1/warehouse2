import { z } from "zod";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SIGNED_DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

/**
 * Bank-account form (feature 13). Account number / sort code are optional
 * full-entry fields: on edit they start blank (masked placeholder) and a
 * blank value means "keep the stored value" — the payload builder omits
 * the key, because an explicit null would clear it server-side.
 */
export const bankAccountSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "NAME IS REQUIRED.")
      .max(100, "NAME MUST BE 100 CHARACTERS OR FEWER."),
    glAccountId: z.string().min(1, "GL ACCOUNT IS REQUIRED."),
    accountNumber: z
      .string()
      .trim()
      .max(50, "ACCOUNT NUMBER MUST BE 50 CHARACTERS OR FEWER."),
    sortCode: z
      .string()
      .trim()
      .max(20, "SORT CODE MUST BE 20 CHARACTERS OR FEWER."),
    currencyCode: z
      .string()
      .trim()
      .min(1, "CURRENCY IS REQUIRED.")
      .max(3, "CURRENCY MUST BE 3 CHARACTERS OR FEWER."),
    openingBalance: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (!text) {
        ctx.addIssue({ code: "custom", message: "OPENING BALANCE IS REQUIRED." });
        return;
      }
      if (!SIGNED_DECIMAL_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message: "OPENING BALANCE MUST BE A NUMBER.",
        });
        return;
      }
      const point = text.indexOf(".");
      const places = point === -1 ? 0 : text.length - point - 1;
      if (places > 2) {
        ctx.addIssue({
          code: "custom",
          message: "OPENING BALANCE MUST HAVE AT MOST 2 DECIMAL PLACES.",
        });
      }
    }),
    openingBalanceDate: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (text && !DATE_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message: "OPENING BALANCE DATE MUST BE A DATE (YYYY-MM-DD).",
        });
      }
    }),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const balance = values.openingBalance.trim();
    // A non-zero opening balance needs its date (backend rule, mirrored).
    const isZero = /^-?0+(\.0+)?$/.test(balance);
    if (balance && !isZero && !SIGNED_DECIMAL_PATTERN.test(balance)) {
      return;
    }
    if (balance && !isZero && !values.openingBalanceDate.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["openingBalanceDate"],
        message: "OPENING BALANCE DATE IS REQUIRED WHEN THE BALANCE IS NOT ZERO.",
      });
    }
  });

export type BankAccountFormValues = z.infer<typeof bankAccountSchema>;
