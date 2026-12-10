import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/inventory/movements")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:stock:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:stock:view" },
      });
    }
  },
  component: MovementsLayout,
});

function MovementsLayout() {
  return <Outlet />;
}
