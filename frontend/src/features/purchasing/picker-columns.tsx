import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { SupplierOut } from "@/features/partners/api";

/**
 * Record-picker columns for the purchase-order screens. Product columns
 * come from the pricing feature's shared `productPickerColumns`; the
 * supplier picker shows code, name, payment terms and location
 * (DESIGN.md record picker).
 */

export function supplierLabel(supplier: SupplierOut): string {
  return `${supplier.code} · ${supplier.name}`;
}

export function supplierPickerColumns(
  paymentTermLabel: (paymentTermId: string | null) => string,
): EntityPickerColumn<SupplierOut>[] {
  return [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "SUPPLIER", render: (row) => row.name },
    {
      key: "terms",
      header: "TERMS",
      secondary: true,
      render: (row) => paymentTermLabel(row.payment_term_id),
    },
    {
      key: "location",
      header: "LOCATION",
      secondary: true,
      render: (row) =>
        [row.city, row.postcode].filter(Boolean).join(" ") || "—",
    },
  ];
}
