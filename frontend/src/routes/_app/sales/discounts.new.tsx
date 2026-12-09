import { createFileRoute, redirect } from "@tanstack/react-router";

import { DiscountFormPage } from "@/features/pricing/discount-form-page";

export const Route = createFileRoute("/_app/sales/discounts/new")({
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
  component: NewDiscountRoute,
});

function NewDiscountRoute() {
  return <DiscountFormPage canEdit />;
}
