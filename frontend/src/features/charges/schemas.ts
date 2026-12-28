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
      .min(1, "Code is required.")
      .max(30, "Code must be 30 characters or fewer."),
    description: z
      .string()
      .trim()
      .max(500, "Description must be 500 characters or fewer."),
    side: z.enum(["SALES", "PURCHASE"], { message: "Side is required." }),
    basis: z.enum(["FLAT", "WEIGHT", "VOLUME"], {
      message: "Basis is required.",
    }),
    appliesPer: z.enum(["ORDER", "SHIPMENT", "RECEIPT"], {
      message: "Applies per is required.",
    }),
    accountRole: z.enum(["PURCHASE_EXPENSE", "FREIGHT_IN", "SALES_REVENUE"], {
      message: "Account role is required.",
    }),
    rate: z.string().superRefine((value, ctx) => {
      const text = value.trim();
      if (!text) {
        ctx.addIssue({ code: "custom", message: "Rate is required." });
        return;
      }
      if (!RATE_PATTERN.test(text)) {
        ctx.addIssue({
          code: "custom",
          message:
            "Rate must be 0 or more, with at most 4 decimal places.",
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
            ? "A sales charge applies per order or shipment."
            : "A purchase charge applies per order or receipt.",
      });
    }
    if (!ACCOUNT_ROLES_BY_SIDE[values.side].includes(values.accountRole)) {
      ctx.addIssue({
        code: "custom",
        path: ["accountRole"],
        message:
          values.side === "SALES"
            ? "A sales charge uses the sales revenue role."
            : "A purchase charge uses the purchase expense or freight in role.",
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
        message: "Valid to must not be before valid from.",
      });
    }
  });

export type ChargeFormValues = z.infer<typeof chargeDefinitionSchema>;
