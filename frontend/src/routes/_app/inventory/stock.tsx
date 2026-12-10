import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/inventory/stock")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:stock:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:stock:view" },
      });
    }
  },
  component: StockLayout,
});

function StockLayout() {
  return <Outlet />;
}
