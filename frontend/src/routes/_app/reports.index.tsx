import { createFileRoute } from "@tanstack/react-router";

import { ReportLauncher } from "@/features/reporting/report-launcher";

export const Route = createFileRoute("/_app/reports/")({
  component: ReportsIndexRoute,
});

function ReportsIndexRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReportLauncher
      canFinancial={auth.hasPermission(session, "reports:financial:view")}
      canOperational={auth.hasPermission(
        session,
        "reports:operational:view",
      )}
    />
  );
}
