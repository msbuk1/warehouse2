import { createFileRoute } from "@tanstack/react-router";

import { PaymentTermListPage } from "@/features/partners/payment-term-list-page";

export const Route = createFileRoute("/_app/master-data/payment-terms/")({
  component: PaymentTermsRoute,
});

function PaymentTermsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentTermListPage
      canEdit={auth.hasPermission(session, "partners:payment-term:edit")}
    />
  );
}
