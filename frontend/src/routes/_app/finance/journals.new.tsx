import { createFileRoute, redirect } from "@tanstack/react-router";

import { JournalEntryPage } from "@/features/ledger/journal-entry-page";

export const Route = createFileRoute("/_app/finance/journals/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:journal:create",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:journal:create" },
      });
    }
  },
  component: NewJournalRoute,
});

function NewJournalRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <JournalEntryPage
      canPost={auth.hasPermission(session, "accounting:journal:post")}
    />
  );
}
