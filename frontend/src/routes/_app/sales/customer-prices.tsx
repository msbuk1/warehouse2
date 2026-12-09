import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/customer-prices")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "sales:pricing:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:pricing:view" },
      });
    }
  },
  component: CustomerPricesLayout,
});

function CustomerPricesLayout() {
  return <Outlet />;
}
