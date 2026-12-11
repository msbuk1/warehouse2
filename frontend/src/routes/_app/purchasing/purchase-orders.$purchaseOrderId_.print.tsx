import { createFileRoute, redirect } from "@tanstack/react-router";

import { PurchaseOrderPrintPage } from "@/features/documents/purchase-order-print-page";

export const Route = createFileRoute(
  "/_app/purchasing/purchase-orders/$purchaseOrderId_/print",
)({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "purchasing:order:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:order:view" },
      });
    }
  },
  validateSearch: (search: Record<string, unknown>) => ({
    template_id:
      typeof search.template_id === "string" && search.template_id !== ""
        ? search.template_id
        : undefined,
  }),
  component: PurchaseOrderPrintRoute,
});

function PurchaseOrderPrintRoute() {
  const { purchaseOrderId } = Route.useParams();
  const { template_id: templateId } = Route.useSearch();
  return (
    <PurchaseOrderPrintPage
      purchaseOrderId={purchaseOrderId}
      templateId={templateId}
    />
  );
}
