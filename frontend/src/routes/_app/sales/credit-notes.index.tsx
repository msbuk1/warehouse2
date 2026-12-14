import { createFileRoute } from "@tanstack/react-router";

import { InvoiceListPage } from "@/features/sales-invoicing/invoice-list-page";

export const Route = createFileRoute("/_app/sales/credit-notes/")({
  component: CreditNotesRoute,
});

function CreditNotesRoute() {
  return <InvoiceListPage fixedInvoiceType="CREDIT_NOTE" />;
}
