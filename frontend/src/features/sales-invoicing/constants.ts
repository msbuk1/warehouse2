import type { StatusPillTone } from "@/components/ui/status-pill";
import { subtractDecimalStrings } from "@/features/inventory/format";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/** Feature 17 vocabulary. Status words mirror the backend `STATUS_LABELS`. */

export const INVOICE_PAGE_SIZE = 8;
export const RETURN_PAGE_SIZE = 8;
export const RECEIPT_PAGE_SIZE = 8;
export const CREDIT_PAGE_SIZE = 8;

export const INVOICE_VIEW_PERMISSION = "sales:invoice:view";
export const INVOICE_ISSUE_PERMISSION = "sales:invoice:issue";
export const INVOICE_VOID_PERMISSION = "sales:invoice:void";
export const INVOICE_WRITEOFF_PERMISSION = "sales:invoice:writeoff";
export const CREDITNOTE_ISSUE_PERMISSION = "sales:creditnote:issue";
export const RETURN_VIEW_PERMISSION = "sales:return:view";
export const RETURN_PROCESS_PERMISSION = "sales:return:process";
export const RECEIPT_VIEW_PERMISSION = "finance:receipt:view";
export const RECEIPT_POST_PERMISSION = "finance:receipt:post";
export const RECEIPT_REVERSE_PERMISSION = "finance:receipt:reverse";

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  ISSUED: t("sales-invoicing.issued", "Issued"),
  PARTIALLY_PAID: t("sales-invoicing.partly-paid", "Partly paid"),
  PAID: t("sales-invoicing.paid", "Paid"),
  WRITTEN_OFF: t("sales-invoicing.written-off", "Written off"),
  VOID: t("sales-invoicing.void", "Void"),
};

export const INVOICE_STATUS_TONES: Record<string, StatusPillTone> = {
  ISSUED: "default",
  PARTIALLY_PAID: "warning",
  PAID: "success",
  WRITTEN_OFF: "muted",
  VOID: "danger",
};

export function invoiceStatusLabel(status: string): string {
  return INVOICE_STATUS_LABELS[status] ?? sentenceCase(status);
}

export function invoiceStatusTone(status: string): StatusPillTone {
  return INVOICE_STATUS_TONES[status] ?? "default";
}

export const INVOICE_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "ISSUED", label: t("sales-invoicing.issued", "Issued") },
  { value: "PARTIALLY_PAID", label: t("sales-invoicing.partly-paid", "Partly paid") },
  { value: "PAID", label: t("sales-invoicing.paid", "Paid") },
  { value: "WRITTEN_OFF", label: t("sales-invoicing.written-off", "Written off") },
  { value: "VOID", label: t("sales-invoicing.void", "Void") },
];

export const INVOICE_TYPE_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "INVOICE", label: t("common.invoices", "Invoices") },
  { value: "CREDIT_NOTE", label: t("sales-invoicing.credit-notes", "Credit notes") },
];

export const RETURN_STATUS_LABELS: Record<string, string> = {
  OPEN: t("common.open", "Open"),
  RECEIVED: t("common.received", "Received"),
  CREDITED: t("sales-invoicing.credited", "Credited"),
  COMPLETE: t("sales-invoicing.complete", "Complete"),
  CANCELLED: t("common.cancelled", "Cancelled"),
};

export function returnStatusLabel(status: string): string {
  return RETURN_STATUS_LABELS[status] ?? sentenceCase(status);
}

export function returnStatusTone(status: string): StatusPillTone {
  if (status === "COMPLETE") return "success";
  if (status === "CANCELLED") return "danger";
  if (status === "RECEIVED" || status === "CREDITED") return "warning";
  return "default";
}

export const RETURN_STATUS_FILTER_OPTIONS = [
  { value: "", label: t("common.all", "All") },
  { value: "OPEN", label: t("common.open", "Open") },
  { value: "RECEIVED", label: t("common.received", "Received") },
  { value: "CREDITED", label: t("sales-invoicing.credited", "Credited") },
  { value: "COMPLETE", label: t("sales-invoicing.complete", "Complete") },
  { value: "CANCELLED", label: t("common.cancelled", "Cancelled") },
];

export const DISPOSITION_OPTIONS = [
  { value: "RESTOCK", label: t("sales-invoicing.restock", "Restock") },
  { value: "QUARANTINE", label: t("sales-invoicing.quarantine", "Quarantine") },
  { value: "SCRAP", label: t("sales-invoicing.scrap", "Scrap") },
];

export function dispositionLabel(value: string | null): string {
  if (!value) return "—";
  return sentenceCase(value);
}

export function subtractDecimal(a: string, b: string): string {
  return subtractDecimalStrings(a, b);
}

export function chargeSourceLabel(charge: {
  source_fulfilment_type: string | null;
  source_sales_order_charge_id?: string | null;
  source_shipment_charge_id: string | null;
  applies_per: string;
}): string {
  if (charge.source_shipment_charge_id) return t("sales-invoicing.shipment", "Shipment");
  if (charge.source_sales_order_charge_id) return t("sales-invoicing.order", "Order");
  if (charge.source_fulfilment_type) {
    return charge.source_fulfilment_type === "SHIPMENT" ? t("sales-invoicing.shipment", "Shipment") : t("sales-invoicing.order", "Order");
  }
  return charge.applies_per === "FULFILMENT" ? t("sales-invoicing.shipment", "Shipment") : t("sales-invoicing.order", "Order");
}
