import { createFileRoute } from "@tanstack/react-router";

import { CustomerPriceListPage } from "@/features/pricing/customer-price-list-page";

export const Route = createFileRoute("/_app/sales/customer-prices/")({
  component: CustomerPricesRoute,
});

function CustomerPricesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerPriceListPage
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
