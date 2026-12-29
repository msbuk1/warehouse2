import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { ProductRecord } from "@/lib/api/catalog";
import type { WarehouseRecord } from "@/lib/api/warehouse";
import type { SupplierOut } from "@/features/partners/api";
import { t } from "@/lib/labels";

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
    header: t("common.sku", "SKU"),
    render: (row) => <span className="sku">{row.sku}</span>,
  },
  { key: "description", header: t("common.product", "Product"), render: (row) => row.description },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (row) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

export const warehousePickerColumns: EntityPickerColumn<WarehouseRecord>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: t("common.warehouse", "Warehouse"), render: (row) => row.name },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (row) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

export const supplierPickerColumns: EntityPickerColumn<SupplierOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: t("common.supplier", "Supplier"), render: (row) => row.name },
  {
    key: "location",
    header: t("common.location", "Location"),
    secondary: true,
    render: (row) =>
      [row.city, row.postcode].filter(Boolean).join(" ") || "—",
  },
];
