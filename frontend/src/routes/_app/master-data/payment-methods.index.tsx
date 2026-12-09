import { createFileRoute } from "@tanstack/react-router";

import { PaymentMethodListPage } from "@/features/partners/payment-method-list-page";

export const Route = createFileRoute("/_app/master-data/payment-methods/")({
  component: PaymentMethodsRoute,
});

function PaymentMethodsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentMethodListPage
      canEdit={auth.hasPermission(session, "partners:payment-method:edit")}
    />
  );
}
