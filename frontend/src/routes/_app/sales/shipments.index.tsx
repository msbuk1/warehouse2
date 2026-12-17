import { createFileRoute } from "@tanstack/react-router";

import { ShipmentListPage } from "@/features/fulfilment/shipment-list-page";

export const Route = createFileRoute("/_app/sales/shipments/")({
  component: ShipmentListRoute,
});

function ShipmentListRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ShipmentListPage
      canDispatch={auth.hasPermission(session, "warehouse:ship:dispatch")}
      canInvoice={auth.hasPermission(session, "sales:invoice:issue")}
    />
  );
}
