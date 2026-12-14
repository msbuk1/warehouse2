import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/purchase-invoices")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:invoice:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:invoice:view" },
      });
    }
  },
  component: PurchaseInvoicesLayout,
});

function PurchaseInvoicesLayout() {
  return <Outlet />;
}
