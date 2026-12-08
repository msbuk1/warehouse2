import { createFileRoute } from "@tanstack/react-router";

import { JournalListPage } from "@/features/ledger/journal-list-page";

export const Route = createFileRoute("/_app/finance/journals/")({
  component: JournalsRoute,
});

function JournalsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <JournalListPage
      canCreate={auth.hasPermission(session, "accounting:journal:create")}
      canReverse={auth.hasPermission(session, "accounting:journal:reverse")}
    />
  );
}
