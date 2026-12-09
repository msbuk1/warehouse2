import { z } from "zod";

import { ACCOUNT_ROLES_BY_SIDE, APPLIES_PER_BY_SIDE } from "./constants";

const RATE_PATTERN = /^\d+(\.\d{1,4})?$/;

/**
 * Charge definition form (06C). Side/basis/applies_per and the account role
 * are constrained client-side to the combinations the backend accepts
 * (SALES: ORDER|SHIPMENT + SALES_REVENUE; PURCHASE: ORDER|RECEIPT +
 * PURCHASE_EXPENSE|FREIGHT_IN); the server still validates with 422.
 * Rate stays a decimal string end to end, never a float.
 */
export const chargeDefinitionSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, "CODE IS REQUIRED.")
      .max(30, "CODE MUST BE 30 CHARACTERS OR FEWER."),
    description: z
      .string()
      .trim()
      .max(500, "DESCRIPTION MUST BE 500 CHARACTERS OR FEWER."),
    side: z.enum(["SALES", "PURCHASE"], { message: "SIDE IS REQUIRED." }),
    basis: z.enum(["FLAT", "WEIGHT", "VOLUME"], {
      message: "BASIS IS REQUIRED.",
    }),
    appliesPer: z.enum(["ORDER", "SHIPMENT", "RECEIPT"], {
      message: "APPLIES PER IS REQUIRED.",
    }),
    accountRole: z.enum(["PURCHASE_EXPENSE", "FREIGHT_IN", "SALES_REVENUE"], {
      message: "ACCOUNT ROLE IS REQUIRED.",
    }),
    rate: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (!text) {
        ctx.addIssue({ code: "custom", message: "RATE IS REQUIRED." });
        return;
      }
      if (!RATE_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message:
            "RATE MUST BE 0 OR MORE, WITH AT MOST 4 DECIMAL PLACES.",
        });
      }
    }),
    vatCodeId: z.string(),
    validFrom: z.string(),
    validTo: z.string(),
    isActive: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (!APPLIES_PER_BY_SIDE[values.side].includes(values.appliesPer)) {
      ctx.addIssue({
        code: "custom",
        path: ["appliesPer"],
        message:
          values.side === "SALES"
            ? "A SALES CHARGE APPLIES PER ORDER OR SHIPMENT."
            : "A PURCHASE CHARGE APPLIES PER ORDER OR RECEIPT.",
      });
    }
    if (!ACCOUNT_ROLES_BY_SIDE[values.side].includes(values.accountRole)) {
      ctx.addIssue({
        code: "custom",
        path: ["accountRole"],
        message:
          values.side === "SALES"
            ? "A SALES CHARGE USES THE SALES_REVENUE ROLE."
            : "A PURCHASE CHARGE USES PURCHASE_EXPENSE OR FREIGHT_IN.",
      });
    }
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

export type ChargeFormValues = z.infer<typeof chargeDefinitionSchema>;
