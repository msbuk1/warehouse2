import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { ProductRecord } from "@/lib/api/catalog";
import type { WarehouseRecord } from "@/lib/api/warehouse";
import type { SupplierOut } from "@/features/partners/api";

/**
 * Record-picker columns for the planning screens. Products show SKU and
 * description; warehouses and suppliers show code and name (DESIGN.md
 * record picker). Labels are codes/names, never GUIDs.
 */

export function productLabel(product: ProductRecord): string {
  return `${product.sku} · ${product.description}`;
}

export function warehouseLabel(warehouse: WarehouseRecord): string {
  return `${warehouse.code} · ${warehouse.name}`;
}

export function supplierLabel(supplier: SupplierOut): string {
  return `${supplier.code} · ${supplier.name}`;
}

export const productPickerColumns: EntityPickerColumn<ProductRecord>[] = [
  {
    key: "sku",
    header: "SKU",
    render: (row) => <span className="sku">{row.sku}</span>,
  },
  { key: "description", header: "Product", render: (row) => row.description },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
  },
];

export const warehousePickerColumns: EntityPickerColumn<WarehouseRecord>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Warehouse", render: (row) => row.name },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
  },
];

export const supplierPickerColumns: EntityPickerColumn<SupplierOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Supplier", render: (row) => row.name },
  {
    key: "location",
    header: "Location",
    secondary: true,
    render: (row) =>
      [row.city, row.postcode].filter(Boolean).join(" ") || "—",
  },
];
