import { createFileRoute } from "@tanstack/react-router";

import { GoodsReceiptEntryPage } from "@/features/purchasing/goods-receipt-entry-page";

export const Route = createFileRoute("/_app/purchasing/goods-receipts/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    purchaseOrderId:
      typeof search.purchaseOrderId === "string" && search.purchaseOrderId
        ? search.purchaseOrderId
        : undefined,
  }),
  component: GoodsReceiptNewRoute,
});

function GoodsReceiptNewRoute() {
  const { auth, session } = Route.useRouteContext();
  const { purchaseOrderId } = Route.useSearch();
  return (
    <GoodsReceiptEntryPage
      presetPurchaseOrderId={purchaseOrderId}
      canCreate={auth.hasPermission(session, "purchasing:receipt:create")}
    />
  );
}
