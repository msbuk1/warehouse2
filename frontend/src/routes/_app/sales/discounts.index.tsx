import { createFileRoute } from "@tanstack/react-router";

import { DiscountListPage } from "@/features/pricing/discount-list-page";

export const Route = createFileRoute("/_app/sales/discounts/")({
  component: DiscountsRoute,
});

function DiscountsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <DiscountListPage
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
