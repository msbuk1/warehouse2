import { createFileRoute, redirect } from "@tanstack/react-router";

import { SalesOrderFormPage } from "@/features/sales/sales-order-form-page";

export const Route = createFileRoute("/_app/sales/sales-orders/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:order:create")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:order:create" },
      });
    }
  },
  component: NewSalesOrderRoute,
});

function NewSalesOrderRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SalesOrderFormPage
      canEdit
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
    />
  );
}
