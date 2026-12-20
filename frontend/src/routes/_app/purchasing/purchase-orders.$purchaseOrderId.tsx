import { createFileRoute } from "@tanstack/react-router";

import { PurchaseOrderFormPage } from "@/features/purchasing/purchase-order-form-page";

export const Route = createFileRoute(
  "/_app/purchasing/purchase-orders/$purchaseOrderId",
)({
  component: PurchaseOrderRoute,
});

function PurchaseOrderRoute() {
  const { purchaseOrderId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseOrderFormPage
      purchaseOrderId={purchaseOrderId}
      canCreate={auth.hasPermission(session, "purchasing:order:create")}
      canEdit={auth.hasPermission(session, "purchasing:order:edit")}
      canConfirm={auth.hasPermission(session, "purchasing:order:confirm")}
      canCancel={auth.hasPermission(session, "purchasing:order:cancel")}
      canOverrideCharges={auth.hasPermission(session, "charges:override")}
      canReceive={auth.hasPermission(session, "purchasing:receipt:create")}
      canClose={auth.hasPermission(session, "purchasing:order:close")}
      canViewReceipts={auth.hasPermission(session, "purchasing:receipt:view")}
      canCreateInvoice={auth.hasPermission(session, "purchasing:invoice:create")}
      buyerLabel={session.user.displayName || session.user.login}
    />
  );
}
