import { createFileRoute } from "@tanstack/react-router";

import { DimensionFormPage } from "@/features/ledger/dimension-form-page";

export const Route = createFileRoute("/_app/finance/dimensions/$dimensionId")({
  component: EditDimensionRoute,
});

function EditDimensionRoute() {
  const { dimensionId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <DimensionFormPage
      dimensionId={dimensionId}
      canEdit={auth.hasPermission(session, "accounting:dimension:edit")}
      canViewValues={auth.hasPermission(
        session,
        "accounting:dimension:value:view",
      )}
      canEditValues={auth.hasPermission(
        session,
        "accounting:dimension:value:edit",
      )}
    />
  );
}
