import { createFileRoute } from "@tanstack/react-router";

import { PaymentTermFormPage } from "@/features/partners/payment-term-form-page";

export const Route = createFileRoute(
  "/_app/master-data/payment-terms/$paymentTermId",
)({
  component: EditPaymentTermRoute,
});

function EditPaymentTermRoute() {
  const { paymentTermId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentTermFormPage
      paymentTermId={paymentTermId}
      canEdit={auth.hasPermission(session, "partners:payment-term:edit")}
    />
  );
}
