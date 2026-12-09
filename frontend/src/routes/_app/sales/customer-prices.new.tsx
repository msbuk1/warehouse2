import { createFileRoute, redirect } from "@tanstack/react-router";

import { CustomerPriceFormPage } from "@/features/pricing/customer-price-form-page";

export const Route = createFileRoute("/_app/sales/customer-prices/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "sales:pricing:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:pricing:edit" },
      });
    }
  },
  component: NewCustomerPriceRoute,
});

function NewCustomerPriceRoute() {
  return <CustomerPriceFormPage canEdit />;
}
