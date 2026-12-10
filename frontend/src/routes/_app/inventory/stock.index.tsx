import { createFileRoute } from "@tanstack/react-router";

import { StockBalancesPage } from "@/features/inventory/stock-balances-page";

export const Route = createFileRoute("/_app/inventory/stock/")({
  component: StockRoute,
});

function StockRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <StockBalancesPage
      canPost={auth.hasPermission(session, "inventory:stock:post")}
      canAdjust={auth.hasPermission(session, "inventory:stock:adjust")}
    />
  );
}
