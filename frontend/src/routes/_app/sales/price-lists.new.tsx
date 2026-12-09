import { createFileRoute, redirect } from "@tanstack/react-router";

import { PriceListFormPage } from "@/features/pricing/price-list-form-page";

export const Route = createFileRoute("/_app/sales/price-lists/new")({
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
  component: NewPriceListRoute,
});

function NewPriceListRoute() {
  return <PriceListFormPage canEdit />;
}
