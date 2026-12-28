import { createFileRoute } from "@tanstack/react-router";

import { FulfilmentMethodListPage } from "@/features/fulfilment-methods/list-page";

export const Route = createFileRoute("/_app/master-data/fulfilment-methods/")({
  component: FulfilmentMethodsRoute,
});

function FulfilmentMethodsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <FulfilmentMethodListPage
      canEdit={auth.hasPermission(session, "sales:fulfilment-method:edit")}
    />
  );
}
