import { createFileRoute } from "@tanstack/react-router";

import { SalesOrderListPage } from "@/features/sales/sales-order-list-page";

export const Route = createFileRoute("/_app/sales/sales-orders/")({
  component: SalesOrdersRoute,
});

function SalesOrdersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SalesOrderListPage
      canCreate={auth.hasPermission(session, "sales:order:create")}
      canAcknowledge={auth.hasPermission(session, "sales:order:acknowledge")}
      canAllocate={auth.hasPermission(session, "sales:allocation:allocate")}
      canCreateShipments={auth.hasPermission(session, "sales:shipment:create")}
    />
  );
}
