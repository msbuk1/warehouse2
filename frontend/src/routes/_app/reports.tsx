import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/reports")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "reports:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "reports:view" },
      });
    }
  },
  component: ReportsLayout,
});

function ReportsLayout() {
  return <Outlet />;
}
