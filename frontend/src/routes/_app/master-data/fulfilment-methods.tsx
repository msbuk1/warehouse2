import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/fulfilment-methods")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "sales:fulfilment-method:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:fulfilment-method:view" },
      });
    }
  },
  component: FulfilmentMethodsLayout,
});

function FulfilmentMethodsLayout() {
  return <Outlet />;
}
