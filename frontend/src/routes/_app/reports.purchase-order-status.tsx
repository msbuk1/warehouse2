import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { PurchaseOrderStatusPage } from "@/features/reporting/purchase-order-status-page";

const searchSchema = z.object({
  status: z.string().optional().default(""),
  supplier_id: z.string().optional().default(""),
  warehouse_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/purchase-order-status")({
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
  component: PurchaseOrderStatusRoute,
});

function PurchaseOrderStatusRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseOrderStatusPage
      search={{
        status: search.status,
        supplierId: search.supplier_id,
        warehouseId: search.warehouse_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            status: next.status,
            supplier_id: next.supplierId,
            warehouse_id: next.warehouseId,
            page: next.page,
          },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
