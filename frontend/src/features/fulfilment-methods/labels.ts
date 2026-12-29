import { t } from "@/lib/labels";

/** Plain wording helpers for fulfilment method settings (feature 47). */

export interface FulfilmentMethodSettings {
  allocation_mode: string;
  ship_complete: boolean;
  non_stock_invoicing: string;
  invoice_timing: string;
}

export const ALLOCATION_MODE_OPTIONS = [
  { value: "AUTOMATIC", label: t("fulfilment-methods.automatic-allocation", "Automatic allocation") },
  { value: "MANUAL", label: t("fulfilment-methods.manual-allocation", "Manual allocation") },
] as const;

export const NON_STOCK_INVOICING_OPTIONS = [
  { value: "WITH_GOODS", label: t("fulfilment-methods.non-stock-with-goods", "Non-stock with goods") },
  { value: "STRAIGHT_TO_INVOICE", label: t("fulfilment-methods.non-stock-straight-to-invoice", "Non-stock straight to invoice") },
] as const;

export const INVOICE_TIMING_OPTIONS = [
  { value: "ON_DESPATCH", label: t("fulfilment-methods.invoice-on-despatch", "Invoice on despatch") },
  { value: "ON_ACKNOWLEDGEMENT", label: t("fulfilment-methods.invoice-on-acknowledgement", "Invoice on acknowledgement") },
] as const;

export const SHIP_COMPLETE_OPTIONS = [
  { value: "false", label: t("fulfilment-methods.no-part-shipments-allowed", "No — part-shipments allowed") },
  { value: "true", label: t("fulfilment-methods.yes-ship-complete-only", "Yes — ship complete only") },
] as const;

export function allocationModeLabel(value: string): string {
  return value === "MANUAL" ? t("fulfilment-methods.manual-allocation", "Manual allocation") : t("fulfilment-methods.automatic-allocation", "Automatic allocation");
}

export function nonStockInvoicingLabel(value: string): string {
  return value === "STRAIGHT_TO_INVOICE"
    ? t("fulfilment-methods.non-stock-straight-to-invoice", "Non-stock straight to invoice")
    : t("fulfilment-methods.non-stock-with-goods", "Non-stock with goods");
}

export function invoiceTimingLabel(value: string): string {
  return value === "ON_ACKNOWLEDGEMENT"
    ? t("fulfilment-methods.invoice-on-acknowledgement", "Invoice on acknowledgement")
    : t("fulfilment-methods.invoice-on-despatch", "Invoice on despatch");
}

export function shipCompleteLabel(value: boolean): string {
  return value ? t("fulfilment-methods.ship-complete", "Ship complete") : t("fulfilment-methods.part-shipments", "Part-shipments");
}

/** One-line summary of a method's settings for lists and the order header. */
export function fulfilmentMethodSummary(
  settings: Partial<FulfilmentMethodSettings> | null | undefined,
): string {
  if (!settings) {
    return "";
  }
  return [
    settings.allocation_mode
      ? allocationModeLabel(settings.allocation_mode)
      : null,
    typeof settings.ship_complete === "boolean"
      ? shipCompleteLabel(settings.ship_complete)
      : null,
    settings.non_stock_invoicing
      ? nonStockInvoicingLabel(settings.non_stock_invoicing)
      : null,
    settings.invoice_timing
      ? invoiceTimingLabel(settings.invoice_timing)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
