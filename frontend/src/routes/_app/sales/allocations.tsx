import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/allocations")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:allocation:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:allocation:view" },
      });
    }
  },
  component: AllocationsLayout,
});

function AllocationsLayout() {
  return <Outlet />;
}
