import { createFileRoute } from "@tanstack/react-router";

import { AllocationDetailPage } from "@/features/fulfilment/allocation-detail-page";

export const Route = createFileRoute(
  "/_app/sales/allocations/$salesOrderId",
)({
  component: AllocationDetailRoute,
});

function AllocationDetailRoute() {
  const { salesOrderId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <AllocationDetailPage
      salesOrderId={salesOrderId}
      canAllocate={auth.hasPermission(session, "sales:allocation:allocate")}
      canRelease={auth.hasPermission(session, "sales:allocation:release")}
      canCreateShipment={auth.hasPermission(
        session,
        "sales:shipment:create",
      )}
      canViewShipments={auth.hasPermission(session, "sales:shipment:view")}
    />
  );
}
