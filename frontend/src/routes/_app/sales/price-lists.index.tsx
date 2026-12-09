import { createFileRoute } from "@tanstack/react-router";

import { PriceListListPage } from "@/features/pricing/price-list-list-page";

export const Route = createFileRoute("/_app/sales/price-lists/")({
  component: PriceListsRoute,
});

function PriceListsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PriceListListPage
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
