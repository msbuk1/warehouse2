import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { BudgetVariancePage } from "@/features/reporting/budget-variance-page";

const text = () => z.string().optional().default("");
const periodNumber = () =>
  z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(z.string().regex(/^([1-9]|1[0-2])?$/))
    .catch("")
    .optional()
    .default("");

const searchSchema = z.object({
  fiscal_year_id: text(),
  budget_id: text(),
  period_from: periodNumber(),
  period_to: periodNumber(),
  view: z.enum(["period", "ytd"]).optional().default("period"),
  show_zeros: z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .optional()
    .default(false),
  dimension_id: text(),
  dimension_mode: z.enum(["", "group", "filter"]).optional().default(""),
  dimension_value_id: text(),
  page: z.coerce.number().optional().default(1),
});

const SCOPES = ["reports:financial:view", "accounting:budget:view"];

export const Route = createFileRoute("/_app/reports/budget-vs-actual")({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    for (const scope of SCOPES) {
      if (!context.auth.hasPermission(context.session, scope)) {
        throw redirect({ to: "/denied", search: { scope } });
      }
    }
  },
  component: BudgetVarianceRoute,
});

function BudgetVarianceRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <BudgetVariancePage
      search={{
        fiscalYearId: search.fiscal_year_id,
        budgetId: search.budget_id,
        periodFrom: search.period_from,
        periodTo: search.period_to,
        view: search.view,
        showZeros: search.show_zeros,
        dimensionId: search.dimension_id,
        dimensionMode: search.dimension_mode,
        dimensionValueId: search.dimension_value_id,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            fiscal_year_id: next.fiscalYearId,
            budget_id: next.budgetId,
            period_from: next.periodFrom,
            period_to: next.periodTo,
            view: next.view,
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
