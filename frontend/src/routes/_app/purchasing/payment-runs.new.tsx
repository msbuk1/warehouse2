import { createFileRoute, redirect } from "@tanstack/react-router";

import { PaymentRunCreatePage } from "@/features/payment-runs/payment-run-create-page";

export const Route = createFileRoute("/_app/purchasing/payment-runs/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "accounting:payment:run")) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:payment:run" },
      });
    }
  },
  component: PaymentRunNewRoute,
});

function PaymentRunNewRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentRunCreatePage
      canRun={auth.hasPermission(session, "accounting:payment:run")}
    />
  );
}
