import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { SupplierOut } from "@/features/partners/api";
import { t } from "@/lib/labels";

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
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: t("common.supplier", "Supplier"), render: (row) => row.name },
    {
      key: "terms",
      header: t("common.terms", "Terms"),
      secondary: true,
      render: (row) => paymentTermLabel(row.payment_term_id),
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      secondary: true,
      render: (row) =>
        [row.city, row.postcode].filter(Boolean).join(" ") || "—",
    },
  ];
}
