import { createFileRoute } from "@tanstack/react-router";

import { ProductCategoryListPage } from "@/features/master-data/product-category-list-page";

export const Route = createFileRoute("/_app/master-data/product-categories/")({
  component: ProductCategoriesRoute,
});

function ProductCategoriesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductCategoryListPage
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
    />
  );
}
