import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type { CustomerOut } from "@/features/partners/api";
import { t } from "@/lib/labels";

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
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: t("common.customer", "Customer"), render: (row) => row.name },
    {
      key: "creditHold",
      header: t("common.credit", "Credit"),
      render: (row) =>
        row.credit_hold ? (
          <span data-testid={`customer-hold-${row.code}`}>{t("sales.on-hold", "On hold")}</span>
        ) : row.credit_warn_only ? (
          <span>{t("sales.warn-only", "Warn only")}</span>
        ) : (
          "—"
        ),
    },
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
