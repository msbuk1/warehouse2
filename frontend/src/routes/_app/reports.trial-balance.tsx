import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { TrialBalancePage } from "@/features/reporting/trial-balance-page";

const boolSearch = () =>
  z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .optional()
    .default(false);

const searchSchema = z.object({
  as_at: z.string().optional().default(""),
  include_closing: boolSearch(),
  show_zeros: boolSearch(),
  dimension_id: z.string().optional().default(""),
  dimension_mode: z.enum(["", "group", "filter"]).optional().default(""),
  dimension_value_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/trial-balance")({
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
  component: TrialBalanceRoute,
});

function TrialBalanceRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <TrialBalancePage
      search={{
        asAt: search.as_at,
        includeClosing: search.include_closing,
        showZeros: search.show_zeros,
        dimensionId: search.dimension_id,
        dimensionMode: search.dimension_mode,
        dimensionValueId: search.dimension_value_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            as_at: next.asAt,
            include_closing: next.includeClosing,
            show_zeros: next.showZeros,
            dimension_id: next.dimensionId,
            dimension_mode:
              next.dimensionMode === "group" || next.dimensionMode === "filter"
                ? next.dimensionMode
                : "",
            dimension_value_id: next.dimensionValueId,
            page: next.page,
          },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
