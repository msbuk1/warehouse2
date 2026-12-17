import { createFileRoute } from "@tanstack/react-router";

import { AllocationWorklistPage } from "@/features/fulfilment/allocation-worklist-page";

export const Route = createFileRoute("/_app/sales/allocations/")({
  component: AllocationWorklistRoute,
});

function AllocationWorklistRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <AllocationWorklistPage
      canAllocate={auth.hasPermission(session, "sales:allocation:allocate")}
      canCreateShipments={auth.hasPermission(session, "sales:shipment:create")}
    />
  );
}
