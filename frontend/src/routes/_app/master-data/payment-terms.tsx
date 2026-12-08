import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/payment-terms")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "partners:payment-term:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:payment-term:view" },
      });
    }
  },
  component: PaymentTermsLayout,
});

function PaymentTermsLayout() {
  return <Outlet />;
}
