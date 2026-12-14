import { createFileRoute } from "@tanstack/react-router";

import { InvoiceListPage } from "@/features/sales-invoicing/invoice-list-page";

export const Route = createFileRoute("/_app/sales/sales-invoices/")({
  component: SalesInvoicesRoute,
});

function SalesInvoicesRoute() {
  return <InvoiceListPage defaultInvoiceType="INVOICE" />;
}
