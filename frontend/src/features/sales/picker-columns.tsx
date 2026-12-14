import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { CustomerOut } from "@/features/partners/api";

/**
 * Record-picker columns for the sales-order screens. The customer
 * picker shows code, name, credit hold and location (DESIGN.md record
 * picker); on-hold customers stay pickable for Planned work and are
 * flagged, while inactive customers are excluded by the query.
 */

export function customerLabel(customer: CustomerOut): string {
  return `${customer.code} · ${customer.name}`;
}

export function salesCustomerPickerColumns(
  paymentTermLabel: (paymentTermId: string | null) => string,
): EntityPickerColumn<CustomerOut>[] {
  return [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "CUSTOMER", render: (row) => row.name },
    {
      key: "creditHold",
      header: "CREDIT",
      render: (row) =>
        row.credit_hold ? (
          <span data-testid={`customer-hold-${row.code}`}>[ ON HOLD ]</span>
        ) : row.credit_warn_only ? (
          <span>[ WARN ONLY ]</span>
        ) : (
          "—"
        ),
    },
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
