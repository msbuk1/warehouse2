import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { PLANNED_PO_VIEW_PERMISSION } from "@/features/planning/constants";

/**
 * Planned-PO layout (feature 19). The list/detail/new routes are children
 * (`planning.planned-pos.index` / `.new` / `.$plannedPoId`); this layout
 * guards the whole section on the planned-PO view scope specifically.
 */
export const Route = createFileRoute("/_app/planning/planned-pos")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, PLANNED_PO_VIEW_PERMISSION)
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: PLANNED_PO_VIEW_PERMISSION },
      });
    }
  },
  component: PlannedPosLayout,
});

function PlannedPosLayout() {
  return <Outlet />;
}
