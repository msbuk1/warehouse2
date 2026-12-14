import { createFileRoute } from "@tanstack/react-router";

import { PaymentDetailPage } from "@/features/purchasing/payment-detail-page";

export const Route = createFileRoute(
  "/_app/purchasing/supplier-payments/$paymentId",
)({
  component: SupplierPaymentRoute,
});

function SupplierPaymentRoute() {
  const { paymentId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentDetailPage
      paymentId={paymentId}
      canReverse={auth.hasPermission(session, "purchasing:payment:reverse")}
    />
  );
}
