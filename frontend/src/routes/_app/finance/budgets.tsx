import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/budgets")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:budget:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:budget:view" },
      });
    }
  },
  component: BudgetsLayout,
});

function BudgetsLayout() {
  return <Outlet />;
}
