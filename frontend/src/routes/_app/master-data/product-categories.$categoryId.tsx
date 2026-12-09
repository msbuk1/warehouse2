import { createFileRoute } from "@tanstack/react-router";

import { ProductCategoryFormPage } from "@/features/master-data/product-category-form-page";

export const Route = createFileRoute(
  "/_app/master-data/product-categories/$categoryId",
)({
  component: EditProductCategoryRoute,
});

function EditProductCategoryRoute() {
  const { categoryId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductCategoryFormPage
      categoryId={categoryId}
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
      canViewPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:view",
      )}
      canEditPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
    />
  );
}
