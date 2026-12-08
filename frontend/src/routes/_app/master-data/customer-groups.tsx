import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/customer-groups")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "partners:customer-group:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:customer-group:view" },
      });
    }
  },
  component: CustomerGroupsLayout,
});

function CustomerGroupsLayout() {
  return <Outlet />;
}
