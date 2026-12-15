import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { PurchaseAnalysisPage } from "@/features/reporting/analysis-report";

const searchSchema = z.object({
  group_by: z.enum(["supplier", "product"]).optional().default("supplier"),
  from_date: z.string().optional().default(""),
  to_date: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/purchase-analysis")({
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
  component: PurchaseAnalysisRoute,
});

function PurchaseAnalysisRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseAnalysisPage
      search={{
        groupBy: search.group_by,
        fromDate: search.from_date,
        toDate: search.to_date,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            group_by: next.groupBy === "product" ? "product" : "supplier",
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
