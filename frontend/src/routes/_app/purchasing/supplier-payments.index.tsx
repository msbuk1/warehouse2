import { createFileRoute } from "@tanstack/react-router";

import { PaymentListPage } from "@/features/purchasing/payment-list-page";

export const Route = createFileRoute("/_app/purchasing/supplier-payments/")({
  component: SupplierPaymentsRoute,
});

function SupplierPaymentsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentListPage
      canCreate={auth.hasPermission(session, "purchasing:payment:create")}
    />
  );
}
