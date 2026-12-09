import { createFileRoute } from "@tanstack/react-router";

import { RecurringListPage } from "@/features/ledger/recurring-list-page";

export const Route = createFileRoute("/_app/finance/recurring/")({
  component: RecurringRoute,
});

function RecurringRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <RecurringListPage
      canEdit={auth.hasPermission(session, "accounting:recurring:edit")}
    />
  );
}
