import type { StatusPillTone } from "@/components/ui/status-pill";
import { subtractDecimalStrings } from "@/features/inventory/format";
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
  ISSUED: "Issued",
  PARTIALLY_PAID: "Partly paid",
  PAID: "Paid",
  WRITTEN_OFF: "Written off",
  VOID: "Void",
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
  { value: "", label: "All" },
  { value: "ISSUED", label: "Issued" },
  { value: "PARTIALLY_PAID", label: "Partly paid" },
  { value: "PAID", label: "Paid" },
  { value: "WRITTEN_OFF", label: "Written off" },
  { value: "VOID", label: "Void" },
];

export const INVOICE_TYPE_FILTER_OPTIONS = [
  { value: "", label: "All" },
  { value: "INVOICE", label: "Invoices" },
  { value: "CREDIT_NOTE", label: "Credit notes" },
];

export const RETURN_STATUS_LABELS: Record<string, string> = {
  OPEN: "Open",
  RECEIVED: "Received",
  CREDITED: "Credited",
  COMPLETE: "Complete",
  CANCELLED: "Cancelled",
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
  { value: "", label: "All" },
  { value: "OPEN", label: "Open" },
  { value: "RECEIVED", label: "Received" },
  { value: "CREDITED", label: "Credited" },
  { value: "COMPLETE", label: "Complete" },
  { value: "CANCELLED", label: "Cancelled" },
];

export const DISPOSITION_OPTIONS = [
  { value: "RESTOCK", label: "Restock" },
  { value: "QUARANTINE", label: "Quarantine" },
  { value: "SCRAP", label: "Scrap" },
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
  if (charge.source_shipment_charge_id) return "Shipment";
  if (charge.source_sales_order_charge_id) return "Order";
  if (charge.source_fulfilment_type) {
    return charge.source_fulfilment_type === "SHIPMENT" ? "Shipment" : "Order";
  }
  return charge.applies_per === "FULFILMENT" ? "Shipment" : "Order";
}
