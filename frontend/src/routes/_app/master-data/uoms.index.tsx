import { createFileRoute } from "@tanstack/react-router";

import { UomListPage } from "@/features/master-data/uom-list-page";

export const Route = createFileRoute("/_app/master-data/uoms/")({
  component: UomsRoute,
});

function UomsRoute() {
  const { auth, session } = Route.useRouteContext();
  return <UomListPage canEdit={auth.hasPermission(session, "catalog:uom:edit")} />;
}
