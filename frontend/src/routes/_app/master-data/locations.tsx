import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/locations")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "warehouse:location:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "warehouse:location:view" },
      });
    }
  },
  component: LocationsLayout,
});

function LocationsLayout() {
  return <Outlet />;
}
