import { createFileRoute } from "@tanstack/react-router";

import { ProductListPage } from "@/features/master-data/product-list-page";

export const Route = createFileRoute("/_app/inventory/products/")({
  component: ProductsRoute,
});

function ProductsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductListPage
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
      canViewUoms={auth.hasPermission(session, "catalog:uom:view")}
    />
  );
}
