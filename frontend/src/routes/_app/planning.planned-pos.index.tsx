import { createFileRoute } from "@tanstack/react-router";

import { PlannedPosListPage } from "@/features/planning/planned-pos-list-page";
import { PLANNED_PO_CREATE_PERMISSION } from "@/features/planning/constants";

export const Route = createFileRoute("/_app/planning/planned-pos/")({
  component: PlannedPosListRoute,
});

function PlannedPosListRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PlannedPosListPage
      canCreate={auth.hasPermission(session, PLANNED_PO_CREATE_PERMISSION)}
    />
  );
}
