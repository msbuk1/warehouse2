import { createFileRoute, redirect } from "@tanstack/react-router";

import { PurchaseOrderFormPage } from "@/features/purchasing/purchase-order-form-page";

export const Route = createFileRoute("/_app/purchasing/purchase-orders/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:order:create")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:order:create" },
      });
    }
  },
  component: NewPurchaseOrderRoute,
});

function NewPurchaseOrderRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseOrderFormPage
      canEdit
      canConfirm={auth.hasPermission(session, "purchasing:order:confirm")}
      canCancel={auth.hasPermission(session, "purchasing:order:cancel")}
      canOverrideCharges={auth.hasPermission(session, "charges:override")}
      canReceive={false}
      canClose={false}
      canViewReceipts={false}
      buyerLabel={session.user.displayName || session.user.login}
    />
  );
}
