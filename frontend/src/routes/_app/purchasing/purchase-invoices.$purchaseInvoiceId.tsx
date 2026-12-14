import { createFileRoute } from "@tanstack/react-router";

import { PurchaseInvoiceDetailPage } from "@/features/purchasing/purchase-invoice-detail-page";

export const Route = createFileRoute(
  "/_app/purchasing/purchase-invoices/$purchaseInvoiceId",
)({
  component: PurchaseInvoiceRoute,
});

function PurchaseInvoiceRoute() {
  const { purchaseInvoiceId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseInvoiceDetailPage
      purchaseInvoiceId={purchaseInvoiceId}
      canVoid={auth.hasPermission(session, "purchasing:invoice:void")}
      canViewPayments={auth.hasPermission(
        session,
        "purchasing:payment:view",
      )}
      canReturnGoods={auth.hasPermission(
        session,
        "purchasing:return:create",
      )}
    />
  );
}
