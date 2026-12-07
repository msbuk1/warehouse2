import { createFileRoute, redirect } from "@tanstack/react-router";

import { ProductTypeFormPage } from "@/features/master-data/product-type-form-page";

export const Route = createFileRoute("/_app/master-data/product-types/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:product:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:product:edit" },
      });
    }
  },
  component: NewProductTypeRoute,
});

function NewProductTypeRoute() {
  return <ProductTypeFormPage canEdit />;
}
