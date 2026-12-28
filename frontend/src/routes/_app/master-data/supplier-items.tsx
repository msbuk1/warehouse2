import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/supplier-items")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:product:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:product:view" },
      });
    }
  },
  component: SupplierItemsLayout,
});

function SupplierItemsLayout() {
  return <Outlet />;
}
