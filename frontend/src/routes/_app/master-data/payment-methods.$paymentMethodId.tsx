import { createFileRoute } from "@tanstack/react-router";

import { PaymentMethodFormPage } from "@/features/partners/payment-method-form-page";

export const Route = createFileRoute(
  "/_app/master-data/payment-methods/$paymentMethodId",
)({
  component: EditPaymentMethodRoute,
});

function EditPaymentMethodRoute() {
  const { paymentMethodId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PaymentMethodFormPage
      paymentMethodId={paymentMethodId}
      canEdit={auth.hasPermission(session, "partners:payment-method:edit")}
    />
  );
}
