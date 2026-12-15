import { createFileRoute } from "@tanstack/react-router";

import { PaymentRunListPage } from "@/features/payment-runs/payment-run-list-page";

export const Route = createFileRoute("/_app/purchasing/payment-runs/")({
  component: PaymentRunsRoute,
});

function PaymentRunsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentRunListPage
      canRun={auth.hasPermission(session, "accounting:payment:run")}
    />
  );
}
