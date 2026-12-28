import { createFileRoute } from "@tanstack/react-router";

import { ProductFormPage } from "@/features/master-data/product-form-page";

export const Route = createFileRoute("/_app/inventory/products/$productId")({
  component: EditProductRoute,
});

function EditProductRoute() {
  const { productId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ProductFormPage
      productId={productId}
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
      canViewUoms={auth.hasPermission(session, "catalog:uom:view")}
      canViewWarehouses={auth.hasPermission(session, "warehouse:warehouse:view")}
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
      canViewSuppliers={auth.hasPermission(session, "partners:supplier:view")}
      canEditSupplierPrice={auth.hasPermission(
        session,
        "catalog:supplier-price:edit",
      )}
      canViewPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:view",
      )}
      canEditPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
      canViewPlanningPolicy={auth.hasPermission(
        session,
        "planning:policy:view",
      )}
      canEditPlanningPolicy={auth.hasPermission(
        session,
        "planning:policy:edit",
      )}
    />
  );
}
