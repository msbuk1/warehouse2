import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/customers")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:customer:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:customer:view" },
      });
    }
  },
  component: CustomersLayout,
});

function CustomersLayout() {
  return <Outlet />;
}
