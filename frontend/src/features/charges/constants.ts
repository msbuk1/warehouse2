import { sourceLabel } from "@/features/ledger/constants";
import { t } from "@/lib/labels";

/**
 * Charge definition vocabulary (feature 06C, X-28). Values mirror the
 * backend enums in `domains/charges/models.py` exactly: a SALES side only
 * allows ORDER/SHIPMENT and the SALES_REVENUE role; PURCHASE only allows
 * ORDER/RECEIPT with PURCHASE_EXPENSE or FREIGHT_IN.
 */
export type ChargeSide = "SALES" | "PURCHASE";
export type ChargeBasis = "FLAT" | "WEIGHT" | "VOLUME";
export type ChargeAppliesPer = "ORDER" | "SHIPMENT" | "RECEIPT";
export type ChargeAccountRole = "PURCHASE_EXPENSE" | "FREIGHT_IN" | "SALES_REVENUE";

export const CHARGE_SIDES: { value: ChargeSide; label: string }[] = [
  { value: "SALES", label: t("common.sales", "Sales") },
  { value: "PURCHASE", label: t("charges.purchase", "Purchase") },
];

export const CHARGE_BASES: { value: ChargeBasis; label: string }[] = [
  { value: "FLAT", label: t("charges.flat", "Flat") },
  { value: "WEIGHT", label: t("charges.weight", "Weight") },
  { value: "VOLUME", label: t("charges.volume", "Volume") },
];

export const APPLIES_PER_BY_SIDE: Record<ChargeSide, ChargeAppliesPer[]> = {
  SALES: ["ORDER", "SHIPMENT"],
  PURCHASE: ["ORDER", "RECEIPT"],
};

export const ACCOUNT_ROLES_BY_SIDE: Record<ChargeSide, ChargeAccountRole[]> = {
  SALES: ["SALES_REVENUE"],
  PURCHASE: ["PURCHASE_EXPENSE", "FREIGHT_IN"],
};

/**
 * Determination transaction type a charge resolves under, by side
 * (backend `CHARGE_TRANSACTION_TYPE_BY_SIDE`): purchase charges post on the
 * purchase invoice, sales charges on the sales invoice.
 */
export const TRANSACTION_TYPE_BY_SIDE: Record<ChargeSide, string> = {
  SALES: "SALES_INVOICE",
  PURCHASE: "PURCHASE_INVOICE",
};

/** Display phrase for a charge effective-account source (GLD-03 shape). */
export function chargeSourceLabel(source: string | null | undefined): string {
  if (source === "RULE_CHARGE_DEFINITION") {
    return t("charges.set-here", "Set here");
  }
  return sourceLabel(source);
}

/** Trims insignificant trailing zeros for display ("12.5000" -> "12.5"). */
export function trimDecimalZeros(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === "") {
    return "—";
  }
  const text = value.trim();
  if (!text.includes(".")) {
    return text;
  }
  const trimmed = text.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "" || trimmed === "-" ? "0" : trimmed;
}
