import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/customer-credits")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "finance:receipt:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "finance:receipt:view" },
      });
    }
  },
  component: CustomerCreditsLayout,
});

function CustomerCreditsLayout() {
  return <Outlet />;
}
