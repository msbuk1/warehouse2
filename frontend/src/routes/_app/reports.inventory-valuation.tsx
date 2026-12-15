import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { InventoryValuationPage } from "@/features/reporting/inventory-valuation-page";

const searchSchema = z.object({
  warehouse_id: z.string().optional().default(""),
  category_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/inventory-valuation")({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "reports:operational:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "reports:operational:view" },
      });
    }
  },
  component: InventoryValuationRoute,
});

function InventoryValuationRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <InventoryValuationPage
      search={{
        warehouseId: search.warehouse_id,
        categoryId: search.category_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            warehouse_id: next.warehouseId,
            category_id: next.categoryId,
            page: next.page,
          },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
