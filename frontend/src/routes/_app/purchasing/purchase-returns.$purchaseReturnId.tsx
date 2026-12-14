import { createFileRoute } from "@tanstack/react-router";

import { PurchaseReturnDetailPage } from "@/features/purchasing/purchase-return-detail-page";

export const Route = createFileRoute(
  "/_app/purchasing/purchase-returns/$purchaseReturnId",
)({
  component: PurchaseReturnRoute,
});

function PurchaseReturnRoute() {
  const { purchaseReturnId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseReturnDetailPage
      purchaseReturnId={purchaseReturnId}
      canReverse={auth.hasPermission(session, "purchasing:return:reverse")}
    />
  );
}
