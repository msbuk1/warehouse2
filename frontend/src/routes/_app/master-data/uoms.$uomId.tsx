import { createFileRoute } from "@tanstack/react-router";

import { UomFormPage } from "@/features/master-data/uom-form-page";

export const Route = createFileRoute("/_app/master-data/uoms/$uomId")({
  component: EditUomRoute,
});

function EditUomRoute() {
  const { uomId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <UomFormPage
      uomId={uomId}
      canEdit={auth.hasPermission(session, "catalog:uom:edit")}
    />
  );
}
