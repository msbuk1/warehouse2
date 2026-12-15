import { createFileRoute } from "@tanstack/react-router";

import { StatementListPage } from "@/features/credit-control/statement-list-page";

export const Route = createFileRoute("/_app/sales/statements/")({
  validateSearch: (search: Record<string, unknown>) => ({
    runId: typeof search.runId === "string" ? search.runId : undefined,
  }),
  component: StatementsRoute,
});

function StatementsRoute() {
  const { auth, session } = Route.useRouteContext();
  const { runId } = Route.useSearch();
  return (
    <StatementListPage
      canRun={auth.hasPermission(session, "sales:statements:run")}
      initialRunId={runId}
    />
  );
}
