import { createFileRoute } from "@tanstack/react-router";

import { DimensionsPage } from "@/features/ledger/dimensions-list-page";

export const Route = createFileRoute("/_app/finance/dimensions/")({
  component: DimensionsRoute,
});

function DimensionsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <DimensionsPage
      canEdit={auth.hasPermission(session, "accounting:dimension:edit")}
    />
  );
}
