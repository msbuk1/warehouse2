import { createFileRoute } from "@tanstack/react-router";

import { BudgetListPage } from "@/features/budgets/budget-list-page";

export const Route = createFileRoute("/_app/finance/budgets/")({
  component: BudgetsRoute,
});

function BudgetsRoute() {
  const { auth, session } = Route.useRouteContext();
  return <BudgetListPage canEdit={auth.hasPermission(session, "accounting:budget:edit")} />;
}
