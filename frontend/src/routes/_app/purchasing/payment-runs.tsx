import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/payment-runs")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "accounting:payment:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:payment:view" },
      });
    }
  },
  component: PaymentRunsLayout,
});

function PaymentRunsLayout() {
  return <Outlet />;
}
