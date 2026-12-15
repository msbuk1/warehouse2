import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/inventory/counts")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:count:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:count:view" },
      });
    }
  },
  component: CountsLayout,
});

function CountsLayout() {
  return <Outlet />;
}
