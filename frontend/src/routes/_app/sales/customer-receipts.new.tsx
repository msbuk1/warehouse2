import { createFileRoute } from "@tanstack/react-router";

import { ReceiptEntryPage } from "@/features/sales-invoicing/receipt-entry-page";

export const Route = createFileRoute("/_app/sales/customer-receipts/new")({
  component: CustomerReceiptNewRoute,
});

function CustomerReceiptNewRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReceiptEntryPage
      canPost={auth.hasPermission(session, "finance:receipt:post")}
    />
  );
}
