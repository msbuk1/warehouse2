import { createFileRoute } from "@tanstack/react-router";

import { SuggestionsPage } from "@/features/planning/suggestions-page";
import { PLANNED_PO_CREATE_PERMISSION } from "@/features/planning/constants";

export const Route = createFileRoute("/_app/planning/suggestions")({
  component: SuggestionsRoute,
});

function SuggestionsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SuggestionsPage
      canReview={auth.hasPermission(session, "planning:suggestion:review")}
      canConvert={auth.hasPermission(session, PLANNED_PO_CREATE_PERMISSION)}
    />
  );
}
