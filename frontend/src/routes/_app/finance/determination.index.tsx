import { createFileRoute } from "@tanstack/react-router";

import { DeterminationListPage } from "@/features/ledger/determination-list-page";

export const Route = createFileRoute("/_app/finance/determination/")({
  component: DeterminationRoute,
});

function DeterminationRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <DeterminationListPage
      canEdit={auth.hasPermission(session, "accounting:determination:edit")}
      canSimulate={auth.hasPermission(
        session,
        "accounting:determination:simulate",
      )}
    />
  );
}
