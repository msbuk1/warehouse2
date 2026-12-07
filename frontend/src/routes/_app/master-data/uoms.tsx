import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/uoms")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:uom:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:uom:view" },
      });
    }
  },
  component: UomsLayout,
});

function UomsLayout() {
  return <Outlet />;
}
