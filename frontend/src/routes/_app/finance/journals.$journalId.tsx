import { createFileRoute } from "@tanstack/react-router";

import { JournalDetailPage } from "@/features/ledger/journal-detail-page";

export const Route = createFileRoute("/_app/finance/journals/$journalId")({
  component: JournalDetailRoute,
});

function JournalDetailRoute() {
  const { journalId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <JournalDetailPage
      journalId={journalId}
      canReverse={auth.hasPermission(session, "accounting:journal:reverse")}
      canCancelScheduledReversal={
        auth.hasPermission(session, "accounting:recurring:post") ||
        auth.hasPermission(session, "accounting:period:reopen")
      }
    />
  );
}
