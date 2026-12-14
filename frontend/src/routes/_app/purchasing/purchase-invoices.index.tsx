import { createFileRoute } from "@tanstack/react-router";

import { PurchaseInvoiceListPage } from "@/features/purchasing/purchase-invoice-list-page";

export const Route = createFileRoute("/_app/purchasing/purchase-invoices/")({
  component: PurchaseInvoicesRoute,
});

function PurchaseInvoicesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PurchaseInvoiceListPage
      canCreate={auth.hasPermission(session, "purchasing:invoice:create")}
    />
  );
}
