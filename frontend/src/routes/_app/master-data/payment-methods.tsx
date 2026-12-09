import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/payment-methods")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "partners:payment-method:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:payment-method:view" },
      });
    }
  },
  component: PaymentMethodsLayout,
});

function PaymentMethodsLayout() {
  return <Outlet />;
}
