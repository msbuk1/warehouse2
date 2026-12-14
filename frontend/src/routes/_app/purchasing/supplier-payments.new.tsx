import { createFileRoute } from "@tanstack/react-router";

import { PaymentEntryPage } from "@/features/purchasing/payment-entry-page";

export const Route = createFileRoute("/_app/purchasing/supplier-payments/new")({
  component: SupplierPaymentNewRoute,
});

function SupplierPaymentNewRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentEntryPage
      canCreate={auth.hasPermission(session, "purchasing:payment:create")}
    />
  );
}
