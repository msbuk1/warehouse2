import { createFileRoute, redirect } from "@tanstack/react-router";

import { ProductCategoryFormPage } from "@/features/master-data/product-category-form-page";

export const Route = createFileRoute("/_app/master-data/product-categories/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:product:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:product:edit" },
      });
    }
  },
  component: NewProductCategoryRoute,
});

function NewProductCategoryRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductCategoryFormPage
      canEdit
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
