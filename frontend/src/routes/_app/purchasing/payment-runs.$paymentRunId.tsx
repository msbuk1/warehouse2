import { createFileRoute } from "@tanstack/react-router";

import { PaymentRunDetailPage } from "@/features/payment-runs/payment-run-detail-page";

export const Route = createFileRoute(
  "/_app/purchasing/payment-runs/$paymentRunId",
)({
  component: PaymentRunDetailRoute,
});

function PaymentRunDetailRoute() {
  const { paymentRunId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentRunDetailPage
      paymentRunId={paymentRunId}
      canRun={auth.hasPermission(session, "accounting:payment:run")}
      canPay={auth.hasPermission(session, "accounting:payment:pay")}
      canCancel={auth.hasPermission(session, "accounting:payment:cancel")}
      canReverse={auth.hasPermission(session, "purchasing:payment:reverse")}
    />
  );
}
