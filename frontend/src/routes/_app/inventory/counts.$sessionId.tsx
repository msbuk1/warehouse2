import { createFileRoute } from "@tanstack/react-router";

import { CountDetailPage } from "@/features/counts/count-detail-page";

export const Route = createFileRoute("/_app/inventory/counts/$sessionId")({
  component: CountDetailRoute,
});

function CountDetailRoute() {
  const { auth, session } = Route.useRouteContext();
  const { sessionId } = Route.useParams();
  return (
    <CountDetailPage
      sessionId={sessionId}
      canExecute={auth.hasPermission(session, "inventory:count:execute")}
      canApprove={auth.hasPermission(session, "inventory:count:approve")}
      canCancel={auth.hasPermission(session, "inventory:count:cancel")}
    />
  );
}
