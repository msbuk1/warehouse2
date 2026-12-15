import { createFileRoute } from "@tanstack/react-router";

import { SuggestionsPage } from "@/features/planning/suggestions-page";

export const Route = createFileRoute("/_app/planning/suggestions")({
  component: SuggestionsRoute,
});

function SuggestionsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SuggestionsPage
      canReview={auth.hasPermission(session, "planning:suggestion:review")}
    />
  );
}
