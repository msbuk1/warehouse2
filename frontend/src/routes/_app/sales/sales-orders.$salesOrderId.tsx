import { createFileRoute } from "@tanstack/react-router";

import { SalesOrderFormPage } from "@/features/sales/sales-order-form-page";

export const Route = createFileRoute(
  "/_app/sales/sales-orders/$salesOrderId",
)({
  component: SalesOrderRoute,
});

function SalesOrderRoute() {
  const { salesOrderId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <SalesOrderFormPage
      salesOrderId={salesOrderId}
      canCreate={auth.hasPermission(session, "sales:order:create")}
      canEdit={auth.hasPermission(session, "sales:order:edit")}
      canAcknowledge={auth.hasPermission(session, "sales:order:acknowledge")}
      canCancel={auth.hasPermission(session, "sales:order:cancel")}
      canClose={auth.hasPermission(session, "sales:order:close")}
      canOverrideCredit={auth.hasPermission(session, "sales:credit:override")}
      canOverrideCharges={auth.hasPermission(session, "charges:override")}
      canOverrideDimension={auth.hasPermission(
        session,
        "accounting:dimension:override",
      )}
      canHoldCustomer={auth.hasPermission(session, "partners:customer:hold")}
      canViewAllocations={auth.hasPermission(
        session,
        "sales:allocation:view",
      )}
      canAllocate={auth.hasPermission(session, "sales:allocation:allocate")}
      canReleaseAllocation={auth.hasPermission(
        session,
        "sales:allocation:release",
      )}
      canCreateShipment={auth.hasPermission(
        session,
        "sales:shipment:create",
      )}
      canViewShipments={auth.hasPermission(session, "sales:shipment:view")}
      canCreateInvoice={auth.hasPermission(session, "sales:invoice:issue")}
      canViewInvoices={auth.hasPermission(session, "sales:invoice:view")}
    />
  );
}
