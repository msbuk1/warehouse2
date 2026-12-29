import { createFileRoute } from "@tanstack/react-router";

import { SupplierItemListPage } from "@/features/supplier-items/list-page";

export const Route = createFileRoute("/_app/master-data/supplier-items/")({
  component: SupplierItemsRoute,
});

function SupplierItemsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierItemListPage
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
    />
  );
}
