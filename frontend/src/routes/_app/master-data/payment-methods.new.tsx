import { createFileRoute, redirect } from "@tanstack/react-router";

import { PaymentMethodFormPage } from "@/features/partners/payment-method-form-page";

export const Route = createFileRoute("/_app/master-data/payment-methods/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:payment-method:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:payment-method:edit" },
      });
    }
  },
  component: NewPaymentMethodRoute,
});

function NewPaymentMethodRoute() {
  return <PaymentMethodFormPage canEdit />;
}
