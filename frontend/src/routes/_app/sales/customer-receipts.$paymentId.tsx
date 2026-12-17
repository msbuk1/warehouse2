import { createFileRoute } from "@tanstack/react-router";

import { ReceiptDetailPage } from "@/features/sales-invoicing/receipt-detail-page";

export const Route = createFileRoute("/_app/sales/customer-receipts/$paymentId")({
  component: CustomerReceiptDetailRoute,
});

function CustomerReceiptDetailRoute() {
  const { paymentId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ReceiptDetailPage
      paymentId={paymentId}
      canReverse={auth.hasPermission(session, "finance:receipt:reverse")}
      canApply={auth.hasPermission(session, "finance:receipt:post")}
    />
  );
}
