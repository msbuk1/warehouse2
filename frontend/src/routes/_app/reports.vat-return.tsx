import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { VatReturnPage } from "@/features/reporting/vat-return-page";

const searchSchema = z.object({
  from: z.string().optional().default(""),
  to: z.string().optional().default(""),
});

export const Route = createFileRoute("/_app/reports/vat-return")({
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
  component: VatReturnRoute,
});

function VatReturnRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <VatReturnPage
      search={{ fromDate: search.from, toDate: search.to }}
      onSearchChange={(next) => {
        void navigate({
          search: { from: next.fromDate, to: next.toDate },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
