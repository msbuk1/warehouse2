import { createFileRoute } from "@tanstack/react-router";

import { ProductTypeFormPage } from "@/features/master-data/product-type-form-page";

export const Route = createFileRoute(
  "/_app/master-data/product-types/$typeCode",
)({
  component: EditProductTypeRoute,
});

function EditProductTypeRoute() {
  const { typeCode } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductTypeFormPage
      typeCode={typeCode}
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
    />
  );
}
