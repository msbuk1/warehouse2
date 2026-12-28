import { createFileRoute } from "@tanstack/react-router";

import { FulfilmentMethodFormPage } from "@/features/fulfilment-methods/form-page";

export const Route = createFileRoute(
  "/_app/master-data/fulfilment-methods/$fulfilmentMethodId",
)({
  component: EditFulfilmentMethodRoute,
});

function EditFulfilmentMethodRoute() {
  const { fulfilmentMethodId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <FulfilmentMethodFormPage
      fulfilmentMethodId={fulfilmentMethodId}
      canEdit={auth.hasPermission(session, "sales:fulfilment-method:edit")}
    />
  );
}
