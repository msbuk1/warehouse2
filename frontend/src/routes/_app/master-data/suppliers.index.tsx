import { createFileRoute } from "@tanstack/react-router";

import { SupplierListPage } from "@/features/partners/supplier-list-page";

export const Route = createFileRoute("/_app/master-data/suppliers/")({
  component: SuppliersRoute,
});

function SuppliersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierListPage
      canEdit={auth.hasPermission(session, "partners:supplier:edit")}
    />
  );
}
