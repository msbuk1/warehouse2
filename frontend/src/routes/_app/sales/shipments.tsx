import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/shipments")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:shipment:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:shipment:view" },
      });
    }
  },
  component: ShipmentsLayout,
});

function ShipmentsLayout() {
  return <Outlet />;
}
