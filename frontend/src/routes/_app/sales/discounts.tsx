import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/discounts")({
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
  component: DiscountsLayout,
});

function DiscountsLayout() {
  return <Outlet />;
}
