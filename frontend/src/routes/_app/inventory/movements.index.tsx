import { createFileRoute } from "@tanstack/react-router";

import { StockLogPage } from "@/features/inventory/stock-log-page";

export const Route = createFileRoute("/_app/inventory/movements/")({
  component: MovementsRoute,
});

function MovementsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <StockLogPage
      canPost={auth.hasPermission(session, "inventory:stock:post")}
      canAdjust={auth.hasPermission(session, "inventory:stock:adjust")}
    />
  );
}
