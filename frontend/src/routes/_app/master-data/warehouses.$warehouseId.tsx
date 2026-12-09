import { createFileRoute } from "@tanstack/react-router";

import { WarehouseFormPage } from "@/features/master-data/warehouse-form-page";

export const Route = createFileRoute(
  "/_app/master-data/warehouses/$warehouseId",
)({
  component: EditWarehouseRoute,
});

function EditWarehouseRoute() {
  const { warehouseId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <WarehouseFormPage
      warehouseId={warehouseId}
      canEdit={auth.hasPermission(session, "warehouse:warehouse:edit")}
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
