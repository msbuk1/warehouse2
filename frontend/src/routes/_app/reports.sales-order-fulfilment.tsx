import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { SalesOrderFulfilmentPage } from "@/features/reporting/sales-order-fulfilment-page";

const searchSchema = z.object({
  status: z.string().optional().default(""),
  customer_id: z.string().optional().default(""),
  warehouse_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/sales-order-fulfilment")({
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
  component: SalesOrderFulfilmentRoute,
});

function SalesOrderFulfilmentRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <SalesOrderFulfilmentPage
      search={{
        status: search.status,
        customerId: search.customer_id,
        warehouseId: search.warehouse_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            status: next.status,
            customer_id: next.customerId,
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
