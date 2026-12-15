import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/credit-control")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "sales:creditcontrol:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:creditcontrol:view" },
      });
    }
  },
  component: CreditControlLayout,
});

function CreditControlLayout() {
  return <Outlet />;
}
