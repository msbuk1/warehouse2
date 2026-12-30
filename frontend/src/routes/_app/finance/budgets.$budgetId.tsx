import { createFileRoute } from "@tanstack/react-router";

import { BudgetPage } from "@/features/budgets/budget-page";

export const Route = createFileRoute("/_app/finance/budgets/$budgetId")({
  component: BudgetRoute,
});

function BudgetRoute() {
  const { budgetId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <BudgetPage
      budgetId={budgetId}
      canEdit={auth.hasPermission(session, "accounting:budget:edit")}
      canCompare={auth.hasPermission(session, "reports:financial:view")}
      canActivate={auth.hasPermission(session, "accounting:budget:activate")}
    />
  );
}
