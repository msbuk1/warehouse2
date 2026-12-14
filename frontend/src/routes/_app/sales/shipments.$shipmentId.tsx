import { createFileRoute } from "@tanstack/react-router";

import { ShipmentDetailPage } from "@/features/fulfilment/shipment-detail-page";

export const Route = createFileRoute("/_app/sales/shipments/$shipmentId")({
  component: ShipmentDetailRoute,
});

function ShipmentDetailRoute() {
  const { shipmentId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ShipmentDetailPage
      shipmentId={shipmentId}
      canPick={auth.hasPermission(session, "warehouse:pick:execute")}
      canDispatch={auth.hasPermission(session, "warehouse:ship:dispatch")}
      canViewAllocations={auth.hasPermission(
        session,
        "sales:allocation:view",
      )}
      canCreateInvoice={auth.hasPermission(session, "sales:invoice:issue")}
      canViewInvoices={auth.hasPermission(session, "sales:invoice:view")}
    />
  );
}
