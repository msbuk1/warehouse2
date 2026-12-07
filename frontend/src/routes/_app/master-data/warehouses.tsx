import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/warehouses")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "warehouse:warehouse:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "warehouse:warehouse:view" },
      });
    }
  },
  component: WarehousesLayout,
});

function WarehousesLayout() {
  return <Outlet />;
}
