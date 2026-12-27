import { createFileRoute } from "@tanstack/react-router";

import { InvoiceDetailPage } from "@/features/sales-invoicing/invoice-detail-page";

export const Route = createFileRoute("/_app/sales/sales-invoices/$salesInvoiceId")({
  component: SalesInvoiceDetailRoute,
});

function SalesInvoiceDetailRoute() {
  const { salesInvoiceId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <InvoiceDetailPage
      salesInvoiceId={salesInvoiceId}
      canEdit={auth.hasPermission(session, "sales:invoice:edit")}
      canVoid={auth.hasPermission(session, "sales:invoice:void")}
      canCredit={auth.hasPermission(session, "sales:creditnote:issue")}
      canWriteoff={auth.hasPermission(session, "sales:invoice:writeoff")}
      canManageCreditControl={auth.hasPermission(
        session,
        "sales:creditcontrol:manage",
      )}
      canViewCreditControl={auth.hasPermission(
        session,
        "sales:creditcontrol:view",
      )}
    />
  );
}
