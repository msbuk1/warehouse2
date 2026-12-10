import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/purchase-orders")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:order:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:order:view" },
      });
    }
  },
  component: PurchaseOrdersLayout,
});

function PurchaseOrdersLayout() {
  return <Outlet />;
}
