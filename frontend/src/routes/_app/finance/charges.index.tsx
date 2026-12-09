import { createFileRoute } from "@tanstack/react-router";

import { ChargeListPage } from "@/features/charges/charge-list-page";

export const Route = createFileRoute("/_app/finance/charges/")({
  component: ChargesRoute,
});

function ChargesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ChargeListPage
      canEdit={auth.hasPermission(session, "charges:definition:edit")}
    />
  );
}
