import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/sales-orders")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:order:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:order:view" },
      });
    }
  },
  component: SalesOrdersLayout,
});

function SalesOrdersLayout() {
  return <Outlet />;
}
