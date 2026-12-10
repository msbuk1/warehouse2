import { createFileRoute } from "@tanstack/react-router";

import { PurchaseOrderListPage } from "@/features/purchasing/purchase-order-list-page";

export const Route = createFileRoute("/_app/purchasing/purchase-orders/")({
  component: PurchaseOrdersRoute,
});

function PurchaseOrdersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseOrderListPage
      canCreate={auth.hasPermission(session, "purchasing:order:create")}
    />
  );
}
