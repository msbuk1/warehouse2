import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { AgedReportPage } from "@/features/reporting/aged-report";

const searchSchema = z.object({
  as_of: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/aged-receivables")({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "reports:financial:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "reports:financial:view" },
      });
    }
  },
  component: AgedReceivablesRoute,
});

function AgedReceivablesRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <AgedReportPage
      kind="receivables"
      search={{ asOf: search.as_of, page: search.page }}
      onSearchChange={(next) => {
        void navigate({
          search: { as_of: next.asOf, page: next.page },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
