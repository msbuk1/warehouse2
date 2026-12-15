import { createFileRoute } from "@tanstack/react-router";

import { SuggestionsPage } from "@/features/credit-control/suggestions-page";

export const Route = createFileRoute("/_app/sales/credit-control/")({
  component: CreditControlRoute,
});

function CreditControlRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SuggestionsPage
      canSuggest={auth.hasPermission(session, "sales:reminder:suggest")}
      canRelease={auth.hasPermission(session, "sales:reminder:release")}
    />
  );
}
