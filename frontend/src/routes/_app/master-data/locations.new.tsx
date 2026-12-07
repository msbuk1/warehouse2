import { createFileRoute, redirect } from "@tanstack/react-router";

import { LocationFormPage } from "@/features/master-data/location-form-page";

export const Route = createFileRoute("/_app/master-data/locations/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "warehouse:location:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "warehouse:location:edit" },
      });
    }
  },
  component: NewLocationRoute,
});

function NewLocationRoute() {
  return <LocationFormPage canEdit />;
}
