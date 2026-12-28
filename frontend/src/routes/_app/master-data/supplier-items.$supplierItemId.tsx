import { createFileRoute } from "@tanstack/react-router";

import { SupplierItemFormPage } from "@/features/supplier-items/form-page";

export const Route = createFileRoute(
  "/_app/master-data/supplier-items/$supplierItemId",
)({
  component: EditSupplierItemRoute,
});

function EditSupplierItemRoute() {
  const { supplierItemId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierItemFormPage
      key={supplierItemId}
      supplierItemId={supplierItemId}
      canEdit={auth.hasPermission(session, "catalog:product:edit")}
      canEditPrice={auth.hasPermission(session, "catalog:supplier-price:edit")}
      canViewSuppliers={auth.hasPermission(session, "partners:supplier:view")}
    />
  );
}
