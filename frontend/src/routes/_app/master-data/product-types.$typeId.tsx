import { createFileRoute } from "@tanstack/react-router";

import { ProductTypeFormPage } from "@/features/master-data/product-type-form-page";

export const Route = createFileRoute(
  "/_app/master-data/product-types/$typeId",
)({
  component: EditProductTypeRoute,
});

function EditProductTypeRoute() {
  const { typeId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductTypeFormPage
      typeId={typeId}
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
    />
  );
}
