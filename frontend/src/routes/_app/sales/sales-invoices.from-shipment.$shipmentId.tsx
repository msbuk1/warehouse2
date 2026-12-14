import { createFileRoute } from "@tanstack/react-router";

import { InvoiceEntryPage } from "@/features/sales-invoicing/invoice-entry-page";

export const Route = createFileRoute(
  "/_app/sales/sales-invoices/from-shipment/$shipmentId",
)({
  component: InvoiceFromShipmentRoute,
});

function InvoiceFromShipmentRoute() {
  const { shipmentId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <InvoiceEntryPage
      shipmentId={shipmentId}
      canIssue={auth.hasPermission(session, "sales:invoice:issue")}
    />
  );
}
