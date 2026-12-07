import { createFileRoute, redirect } from "@tanstack/react-router";

import { WarehouseFormPage } from "@/features/master-data/warehouse-form-page";

export const Route = createFileRoute("/_app/master-data/warehouses/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "warehouse:warehouse:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "warehouse:warehouse:edit" },
      });
    }
  },
  component: NewWarehouseRoute,
});

function NewWarehouseRoute() {
  return <WarehouseFormPage canEdit />;
}
