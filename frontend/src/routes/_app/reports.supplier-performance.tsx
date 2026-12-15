import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { SupplierPerformancePage } from "@/features/reporting/supplier-performance-page";

const searchSchema = z.object({
  from_date: z.string().optional().default(""),
  to_date: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/supplier-performance")({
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
  component: SupplierPerformanceRoute,
});

function SupplierPerformanceRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierPerformancePage
      search={{
        fromDate: search.from_date,
        toDate: search.to_date,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            from_date: next.fromDate,
            to_date: next.toDate,
            page: next.page,
          },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
