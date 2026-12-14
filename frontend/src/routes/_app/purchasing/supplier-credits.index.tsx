import { createFileRoute } from "@tanstack/react-router";

import { PartyCreditListPage } from "@/features/purchasing/party-credit-list-page";

export const Route = createFileRoute("/_app/purchasing/supplier-credits/")({
  component: SupplierCreditsRoute,
});

function SupplierCreditsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PartyCreditListPage
      canApply={auth.hasPermission(session, "purchasing:payment:create")}
    />
  );
}
