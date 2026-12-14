import { createFileRoute } from "@tanstack/react-router";

import { PurchaseReturnEntryPage } from "@/features/purchasing/purchase-return-entry-page";

export const Route = createFileRoute("/_app/purchasing/purchase-returns/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    purchaseInvoiceId:
      typeof search.purchaseInvoiceId === "string" && search.purchaseInvoiceId
        ? search.purchaseInvoiceId
        : undefined,
  }),
  component: PurchaseReturnNewRoute,
});

function PurchaseReturnNewRoute() {
  const { auth, session } = Route.useRouteContext();
  const { purchaseInvoiceId } = Route.useSearch();
  return (
    <PurchaseReturnEntryPage
      presetPurchaseInvoiceId={purchaseInvoiceId}
      canCreate={auth.hasPermission(session, "purchasing:return:create")}
    />
  );
}
