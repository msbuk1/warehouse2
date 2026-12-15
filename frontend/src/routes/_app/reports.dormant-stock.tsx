import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { DormantStockPage } from "@/features/reporting/dormant-stock-page";

const searchSchema = z.object({
  days: z.string().optional().default(""),
  warehouse_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/dormant-stock")({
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
  component: DormantStockRoute,
});

function DormantStockRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <DormantStockPage
      search={{
        days: search.days,
        warehouseId: search.warehouse_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            days: next.days,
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
