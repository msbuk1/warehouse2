import { createFileRoute, redirect } from "@tanstack/react-router";

import { ProductFormPage } from "@/features/master-data/product-form-page";

export const Route = createFileRoute("/_app/inventory/products/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:product:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:product:edit" },
      });
    }
  },
  component: NewProductRoute,
});

function NewProductRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductFormPage
      canEdit
      canViewUoms={auth.hasPermission(session, "catalog:uom:view")}
      canViewWarehouses={auth.hasPermission(session, "warehouse:warehouse:view")}
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
      canViewSuppliers={auth.hasPermission(session, "partners:supplier:view")}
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
