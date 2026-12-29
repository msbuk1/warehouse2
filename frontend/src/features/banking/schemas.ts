import { z } from "zod";

import { t } from "@/lib/labels";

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
      .min(1, t("common.name-is-required", "Name is required."))
      .max(100, t("common.name-must-be-100-characters-or-fewer", "Name must be 100 characters or fewer.")),
    glAccountId: z.string().min(1, t("banking.gl-account-is-required", "GL account is required.")),
    accountNumber: z
      .string()
      .trim()
      .max(50, t(
        "banking.account-number-must-be-50-characters-or",
        "Account number must be 50 characters or fewer.",
      )),
    sortCode: z
      .string()
      .trim()
      .max(20, t("banking.sort-code-must-be-20-characters-or", "Sort code must be 20 characters or fewer.")),
    currencyCode: z
      .string()
      .trim()
      .min(1, t("banking.currency-is-required", "Currency is required."))
      .max(3, t("banking.currency-must-be-3-characters-or-fewer", "Currency must be 3 characters or fewer.")),
    openingBalance: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (!text) {
        ctx.addIssue({ code: "custom", message: t("banking.opening-balance-is-required", "Opening balance is required.") });
        return;
      }
      if (!SIGNED_DECIMAL_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message: t("banking.opening-balance-must-be-a-number", "Opening balance must be a number."),
        });
        return;
      }
      const point = text.indexOf(".");
      const places = point === -1 ? 0 : text.length - point - 1;
      if (places > 2) {
        ctx.addIssue({
          code: "custom",
          message: t(
            "banking.opening-balance-must-have-at-most-2",
            "Opening balance must have at most 2 decimal places.",
          ),
        });
      }
    }),
    openingBalanceDate: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (text && !DATE_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message: t(
            "banking.opening-balance-date-must-be-a-date",
            "Opening balance date must be a date (YYYY-MM-DD).",
          ),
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
        message: t(
          "banking.opening-balance-date-is-required-when-the",
          "Opening balance date is required when the balance is not zero.",
        ),
      });
    }
  });

export type BankAccountFormValues = z.infer<typeof bankAccountSchema>;
