import { createFileRoute } from "@tanstack/react-router";

import { LocationFormPage } from "@/features/master-data/location-form-page";

export const Route = createFileRoute(
  "/_app/master-data/locations/$locationId",
)({
  component: EditLocationRoute,
});

function EditLocationRoute() {
  const { locationId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <LocationFormPage
      locationId={locationId}
      canEdit={auth.hasPermission(session, "warehouse:location:edit")}
      canViewLocation={auth.hasPermission(session, "warehouse:location:view")}
    />
  );
}
