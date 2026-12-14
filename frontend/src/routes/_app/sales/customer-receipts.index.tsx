import { createFileRoute } from "@tanstack/react-router";

import { ReceiptListPage } from "@/features/sales-invoicing/receipt-list-page";

export const Route = createFileRoute("/_app/sales/customer-receipts/")({
  component: CustomerReceiptsRoute,
});

function CustomerReceiptsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReceiptListPage
      canCreate={auth.hasPermission(session, "finance:receipt:post")}
    />
  );
}
