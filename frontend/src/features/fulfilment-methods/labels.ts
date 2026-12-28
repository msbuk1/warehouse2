/** Plain wording helpers for fulfilment method settings (feature 47). */

export interface FulfilmentMethodSettings {
  allocation_mode: string;
  ship_complete: boolean;
  non_stock_invoicing: string;
  invoice_timing: string;
}

export const ALLOCATION_MODE_OPTIONS = [
  { value: "AUTOMATIC", label: "Automatic allocation" },
  { value: "MANUAL", label: "Manual allocation" },
] as const;

export const NON_STOCK_INVOICING_OPTIONS = [
  { value: "WITH_GOODS", label: "Non-stock with goods" },
  { value: "STRAIGHT_TO_INVOICE", label: "Non-stock straight to invoice" },
] as const;

export const INVOICE_TIMING_OPTIONS = [
  { value: "ON_DESPATCH", label: "Invoice on despatch" },
  { value: "ON_ACKNOWLEDGEMENT", label: "Invoice on acknowledgement" },
] as const;

export const SHIP_COMPLETE_OPTIONS = [
  { value: "false", label: "No — part-shipments allowed" },
  { value: "true", label: "Yes — ship complete only" },
] as const;

export function allocationModeLabel(value: string): string {
  return value === "MANUAL" ? "Manual allocation" : "Automatic allocation";
}

export function nonStockInvoicingLabel(value: string): string {
  return value === "STRAIGHT_TO_INVOICE"
    ? "Non-stock straight to invoice"
    : "Non-stock with goods";
}

export function invoiceTimingLabel(value: string): string {
  return value === "ON_ACKNOWLEDGEMENT"
    ? "Invoice on acknowledgement"
    : "Invoice on despatch";
}

export function shipCompleteLabel(value: boolean): string {
  return value ? "Ship complete" : "Part-shipments";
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
