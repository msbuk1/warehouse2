import { createFileRoute } from "@tanstack/react-router";

import { CountsListPage } from "@/features/counts/counts-list-page";

export const Route = createFileRoute("/_app/inventory/counts/")({
  component: CountsRoute,
});

function CountsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CountsListPage
      canCreate={auth.hasPermission(session, "inventory:count:create")}
    />
  );
}
