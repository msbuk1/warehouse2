import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { SupplierItemFormPage } from "@/features/supplier-items/form-page";

export const Route = createFileRoute("/_app/master-data/supplier-items/new")({
  validateSearch: z.object({ supplierId: z.string().optional() }),
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:product:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:product:edit" },
      });
    }
  },
  component: NewSupplierItemRoute,
});

function NewSupplierItemRoute() {
  const { supplierId } = Route.useSearch();
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierItemFormPage
      initialSupplierId={supplierId}
      canEdit
      canEditPrice={auth.hasPermission(session, "catalog:supplier-price:edit")}
      canViewSuppliers={auth.hasPermission(session, "partners:supplier:view")}
    />
  );
}
