import { createFileRoute } from "@tanstack/react-router";

import { GoodsReceiptDetailPage } from "@/features/purchasing/goods-receipt-detail-page";

export const Route = createFileRoute(
  "/_app/purchasing/goods-receipts/$goodsReceiptId",
)({
  component: GoodsReceiptRoute,
});

function GoodsReceiptRoute() {
  const { goodsReceiptId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <GoodsReceiptDetailPage
      goodsReceiptId={goodsReceiptId}
      canReverse={auth.hasPermission(session, "purchasing:receipt:reverse")}
    />
  );
}
