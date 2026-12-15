import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { BalanceSheetPage } from "@/features/reporting/balance-sheet-page";

const boolSearch = () =>
  z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .optional()
    .default(false);

const searchSchema = z.object({
  as_at: z.string().optional().default(""),
  show_comparatives: boolSearch(),
  show_zeros: boolSearch(),
  dimension_id: z.string().optional().default(""),
  dimension_mode: z.enum(["", "group", "filter"]).optional().default(""),
  dimension_value_id: z.string().optional().default(""),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/balance-sheet")({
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
  component: BalanceSheetRoute,
});

function BalanceSheetRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <BalanceSheetPage
      search={{
        asAt: search.as_at,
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
            as_at: next.asAt,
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
