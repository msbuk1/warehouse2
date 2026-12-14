import { createFileRoute } from "@tanstack/react-router";

import { PurchaseReturnListPage } from "@/features/purchasing/purchase-return-list-page";

export const Route = createFileRoute("/_app/purchasing/purchase-returns/")({
  component: PurchaseReturnsRoute,
});

function PurchaseReturnsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseReturnListPage
      canCreate={auth.hasPermission(session, "purchasing:return:create")}
    />
  );
}
