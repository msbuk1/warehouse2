import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/master-data/suppliers")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:supplier:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:supplier:view" },
      });
    }
  },
  component: SuppliersLayout,
});

function SuppliersLayout() {
  return <Outlet />;
}
