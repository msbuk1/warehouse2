import { createFileRoute, redirect } from "@tanstack/react-router";

import { DashboardPage } from "@/features/dashboard/dashboard-page";

export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "dashboard:view")) {
      throw redirect({ to: "/denied", search: { scope: "dashboard:view" } });
    }
  },
  component: DashboardPage,
});
