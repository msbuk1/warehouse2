import { createFileRoute } from "@tanstack/react-router";

import { ForecastsListPage } from "@/features/planning/forecasts-list-page";

export const Route = createFileRoute("/_app/planning/forecasts")({
  component: ForecastsRoute,
});

function ForecastsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ForecastsListPage
      canEdit={auth.hasPermission(session, "planning:forecast:edit")}
      canImport={auth.hasPermission(session, "planning:forecast:import")}
    />
  );
}
