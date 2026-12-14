import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/supplier-payments")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:payment:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:payment:view" },
      });
    }
  },
  component: SupplierPaymentsLayout,
});

function SupplierPaymentsLayout() {
  return <Outlet />;
}
