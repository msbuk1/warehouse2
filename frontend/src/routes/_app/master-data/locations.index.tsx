import { createFileRoute } from "@tanstack/react-router";

import { LocationListPage } from "@/features/master-data/location-list-page";

export const Route = createFileRoute("/_app/master-data/locations/")({
  component: LocationsRoute,
});

function LocationsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <LocationListPage
      canEdit={auth.hasPermission(session, "warehouse:location:edit")}
    />
  );
}
