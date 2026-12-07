import { createFileRoute } from "@tanstack/react-router";

import { WarehouseListPage } from "@/features/master-data/warehouse-list-page";

export const Route = createFileRoute("/_app/master-data/warehouses/")({
  component: WarehousesRoute,
});

function WarehousesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <WarehouseListPage
      canEdit={auth.hasPermission(session, "warehouse:warehouse:edit")}
    />
  );
}
