import { createFileRoute } from "@tanstack/react-router";

import { GoodsReceiptListPage } from "@/features/purchasing/goods-receipt-list-page";

export const Route = createFileRoute("/_app/purchasing/goods-receipts/")({
  component: GoodsReceiptsRoute,
});

function GoodsReceiptsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <GoodsReceiptListPage
      canCreate={auth.hasPermission(session, "purchasing:receipt:create")}
    />
  );
}
