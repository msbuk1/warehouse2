import { createFileRoute } from "@tanstack/react-router";

import { PurchaseInvoiceEntryPage } from "@/features/purchasing/purchase-invoice-entry-page";

export const Route = createFileRoute("/_app/purchasing/purchase-invoices/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    purchaseOrderId:
      typeof search.purchaseOrderId === "string" && search.purchaseOrderId
        ? search.purchaseOrderId
        : undefined,
  }),
  component: PurchaseInvoiceNewRoute,
});

function PurchaseInvoiceNewRoute() {
  const { auth, session } = Route.useRouteContext();
  const { purchaseOrderId } = Route.useSearch();
  return (
    <PurchaseInvoiceEntryPage
      presetPurchaseOrderId={purchaseOrderId}
      canCreate={auth.hasPermission(session, "purchasing:invoice:create")}
      canViewDetermination={auth.hasPermission(
        session,
        "accounting:determination:view",
      )}
    />
  );
}
