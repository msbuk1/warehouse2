import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/charges")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "charges:definition:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "charges:definition:view" },
      });
    }
  },
  component: ChargesLayout,
});

function ChargesLayout() {
  return <Outlet />;
}
