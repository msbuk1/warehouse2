import { createFileRoute } from "@tanstack/react-router";

import { LotsListPage } from "@/features/inventory/lots-list-page";

export const Route = createFileRoute("/_app/inventory/lots/")({
  component: LotsRoute,
});

function LotsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <LotsListPage
      canEdit={auth.hasPermission(session, "inventory:lot:edit")}
    />
  );
}
