import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { ProfitLossPage } from "@/features/reporting/profit-loss-page";

const boolSearch = () =>
  z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .optional()
    .default(false);

const searchSchema = z.object({
  from_date: z.string().optional().default(""),
  to_date: z.string().optional().default(""),
  show_comparatives: boolSearch(),
  show_zeros: boolSearch(),
  dimension_id: z.string().optional().default(""),
  dimension_mode: z.enum(["", "group", "filter"]).optional().default(""),
  dimension_value_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/profit-loss")({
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
  component: ProfitLossRoute,
});

function ProfitLossRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <ProfitLossPage
      search={{
        fromDate: search.from_date,
        toDate: search.to_date,
        showComparatives: search.show_comparatives,
        showZeros: search.show_zeros,
        dimensionId: search.dimension_id,
        dimensionMode: search.dimension_mode,
        dimensionValueId: search.dimension_value_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            from_date: next.fromDate,
            to_date: next.toDate,
            show_comparatives: next.showComparatives,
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
