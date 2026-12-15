import { createFileRoute } from "@tanstack/react-router";

import { PlannedPoFormPage } from "@/features/planning/planned-pos-form-page";
import {
  PLANNED_PO_CANCEL_PERMISSION,
  PLANNED_PO_CREATE_PERMISSION,
  PLANNED_PO_EDIT_PERMISSION,
  PLANNED_PO_RELEASE_PERMISSION,
} from "@/features/planning/constants";

export const Route = createFileRoute("/_app/planning/planned-pos/$plannedPoId")({
  component: PlannedPoRoute,
});

function PlannedPoRoute() {
  const { plannedPoId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PlannedPoFormPage
      plannedPoId={plannedPoId}
      canCreate={auth.hasPermission(session, PLANNED_PO_CREATE_PERMISSION)}
      canEdit={auth.hasPermission(session, PLANNED_PO_EDIT_PERMISSION)}
      canCancel={auth.hasPermission(session, PLANNED_PO_CANCEL_PERMISSION)}
      canRelease={auth.hasPermission(session, PLANNED_PO_RELEASE_PERMISSION)}
      canViewReleasedPo={auth.hasPermission(session, "purchasing:order:view")}
    />
  );
}
