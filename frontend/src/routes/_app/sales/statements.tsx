import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/statements")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:statements:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:statements:view" },
      });
    }
  },
  component: StatementsLayout,
});

function StatementsLayout() {
  return <Outlet />;
}
