import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/inventory/lots")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:lot:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:lot:view" },
      });
    }
  },
  component: LotsLayout,
});

function LotsLayout() {
  return <Outlet />;
}
