import { createFileRoute } from "@tanstack/react-router";

import { ProductTypeListPage } from "@/features/master-data/product-type-list-page";

export const Route = createFileRoute("/_app/master-data/product-types/")({
  component: ProductTypesRoute,
});

function ProductTypesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductTypeListPage
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
    />
  );
}
