import { z } from "zod";

import { normalizeDecimalText } from "@/features/ledger/format";
import { isCountedQuantity } from "@/features/inventory/schemas";

/**
 * Client validation mirroring the backend contract (feature 20): warehouse
 * required on create; a counted quantity is a decimal string (at most 4dp,
 * never a float) and blanks are uncounted, never zero; decision reasons are
 * at least 3 characters; cancel needs a reason; the posting reason is at
 * most 255 characters.
 */

export const countCreateSchema = z.object({
  warehouseId: z.string().min(1, "WAREHOUSE IS REQUIRED."),
  scopeLocationIds: z
    .array(z.string().min(1))
    .min(1, "SELECT AT LEAST ONE LOCATION."),
  scopeProductIds: z.array(z.string().min(1)),
});

export type CountCreateValues = z.infer<typeof countCreateSchema>;

/** Blank text means "not counted yet" — it is never sent as zero. */
export function isBlankCountedText(value: string): boolean {
  return value.trim() === "";
}

/** A savable counted quantity: non-blank decimal text, >= 0, at most 4dp. */
export function isSavableCountedQuantity(value: string): boolean {
  const text = normalizeDecimalText(value);
  return text !== "" && isCountedQuantity(text);
}

export const decisionReasonSchema = z
  .string()
  .trim()
  .min(3, "REASON MUST BE AT LEAST 3 CHARACTERS.");

export const cancelReasonSchema = z
  .string()
  .trim()
  .min(1, "REASON IS REQUIRED TO CANCEL.");

export const postReasonSchema = z
  .string()
  .trim()
  .max(255, "REASON MUST BE 255 CHARACTERS OR FEWER.");
