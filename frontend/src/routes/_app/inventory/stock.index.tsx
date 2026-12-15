import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { StockBalancesPage } from "@/features/inventory/stock-balances-page";

// Optional prefill from report drills (valuation / stock position):
// all unset keeps the plain stock list behaviour unchanged.
const searchSchema = z.object({
  product_id: z.string().optional(),
  warehouse_id: z.string().optional(),
  location_id: z.string().optional(),
});

export const Route = createFileRoute("/_app/inventory/stock/")({
  validateSearch: searchSchema,
  component: StockRoute,
});

function StockRoute() {
  const { product_id, warehouse_id, location_id } = Route.useSearch();
  const { auth, session } = Route.useRouteContext();
  return (
    <StockBalancesPage
      canPost={auth.hasPermission(session, "inventory:stock:post")}
      canAdjust={auth.hasPermission(session, "inventory:stock:adjust")}
      initialProductId={product_id}
      initialWarehouseId={warehouse_id}
      initialLocationId={location_id}
    />
  );
}
