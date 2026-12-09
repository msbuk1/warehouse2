import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/price-lists")({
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
  component: PriceListsLayout,
});

function PriceListsLayout() {
  return <Outlet />;
}
