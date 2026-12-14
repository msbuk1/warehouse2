import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/sales-returns")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:return:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:return:view" },
      });
    }
  },
  component: SalesReturnsLayout,
});

function SalesReturnsLayout() {
  return <Outlet />;
}
