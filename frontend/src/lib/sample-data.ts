export interface ProductRecord {
  kind: "product";
  sku: string;
  name: string;
  category: string;
  uom: string;
  wac: number;
  onHand: number;
}

export interface SupplierRecord {
  kind: "supplier";
  code: string;
  name: string;
  terms: string;
  location: string;
}

export type PickerRecord = ProductRecord | SupplierRecord;

export const PRODUCTS: ProductRecord[] = [
  { kind: "product", sku: "FG-001-01", name: "Industrial Bearing 6204", category: "Bearings", uom: "EA", wac: 4.82, onHand: 1240 },
  { kind: "product", sku: "RM-014-02", name: "Steel Rod 12mm", category: "Raw Material", uom: "M", wac: 8.15, onHand: 860 },
  { kind: "product", sku: "PK-003-01", name: "Shipping Carton 400×300", category: "Packaging", uom: "EA", wac: 0.74, onHand: 3200 },
  { kind: "product", sku: "FG-002-01", name: "Hydraulic Pump HP-40", category: "Hydraulics", uom: "EA", wac: 128.5, onHand: 64 },
  { kind: "product", sku: "RM-022-01", name: "Hydraulic Oil ISO 46", category: "Lubricants", uom: "L", wac: 3.2, onHand: 540 },
  { kind: "product", sku: "FG-003-01", name: "Conveyor Roller 50mm", category: "Conveyors", uom: "EA", wac: 12.95, onHand: 210 },
  { kind: "product", sku: "PK-004-01", name: "Pallet Wrap 500mm", category: "Packaging", uom: "ROLL", wac: 6.4, onHand: 180 },
  { kind: "product", sku: "RM-031-01", name: "Aluminium Sheet 2mm", category: "Raw Material", uom: "M2", wac: 18.75, onHand: 96 },
];

export const SUPPLIERS: SupplierRecord[] = [
  { kind: "supplier", code: "SUP-0007", name: "Northwind Components", terms: "Net 30", location: "LEEDS · GB" },
  { kind: "supplier", code: "SUP-0012", name: "Baltic Fasteners", terms: "Net 14", location: "RIGA · LV" },
  { kind: "supplier", code: "SUP-0021", name: "Meridian Packaging", terms: "Net 30", location: "SHEFFIELD · GB" },
  { kind: "supplier", code: "SUP-0034", name: "Vertex Hydraulics", terms: "COD", location: "COVENTRY · GB" },
];

export interface PurchaseOrderRow {
  po: string;
  supplier: string;
  status: "CONFIRMED" | "PART. RECEIVED" | "ENTERED";
  statusTone: "default" | "warning" | "muted";
  total: string;
}

export const PURCHASE_ORDERS: PurchaseOrderRow[] = [
  { po: "PO-20261205-001", supplier: "Northwind Components", status: "CONFIRMED", statusTone: "default", total: "£5,750.40" },
  { po: "PO-20261204-003", supplier: "HydraFlow Ltd", status: "PART. RECEIVED", statusTone: "warning", total: "£8,415.50" },
  { po: "PO-20261204-002", supplier: "PackRight Supplies", status: "CONFIRMED", statusTone: "default", total: "£1,240.75" },
  { po: "PO-20261203-004", supplier: "SteelCore Metals", status: "CONFIRMED", statusTone: "default", total: "£12,980.00" },
  { po: "PO-20261202-002", supplier: "BearingWorks", status: "PART. RECEIVED", statusTone: "warning", total: "£2,175.00" },
  { po: "PO-20261202-001", supplier: "Northwind Components", status: "ENTERED", statusTone: "muted", total: "£980.40" },
  { po: "PO-20261201-005", supplier: "HydraFlow Ltd", status: "CONFIRMED", statusTone: "default", total: "£6,300.00" },
];

export interface ReorderRow {
  sku: string;
  name: string;
  stock: string;
  suggest: string;
}

export const REORDER_ROWS: ReorderRow[] = [
  { sku: "FG-005-01", name: "Gearbox GX-22", stock: "6 / 8", suggest: "4 EA" },
  { sku: "FG-004-01", name: "Control Panel CP-12", stock: "7 / 10", suggest: "5 EA" },
  { sku: "PK-004-01", name: "Pallet Wrap 500mm", stock: "32 / 40", suggest: "16 ROLL" },
  { sku: "RM-022-01", name: "Hydraulic Oil ISO 46", stock: "62 / 80", suggest: "24 L" },
];

export function formatGBP(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
  }).format(value);
}

export function formatMinorGBP(minor: number): string {
  return formatGBP(minor / 100);
}
