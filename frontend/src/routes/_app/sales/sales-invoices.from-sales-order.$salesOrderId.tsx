import { createFileRoute } from "@tanstack/react-router";

import { InvoiceEntryPage } from "@/features/sales-invoicing/invoice-entry-page";

export const Route = createFileRoute(
  "/_app/sales/sales-invoices/from-sales-order/$salesOrderId",
)({
  component: InvoiceFromSalesOrderRoute,
});

function InvoiceFromSalesOrderRoute() {
  const { salesOrderId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <InvoiceEntryPage
      salesOrderId={salesOrderId}
      canIssue={auth.hasPermission(session, "sales:invoice:issue")}
    />
  );
}
