import { createFileRoute, redirect } from "@tanstack/react-router";

import { PaymentTermFormPage } from "@/features/partners/payment-term-form-page";

export const Route = createFileRoute("/_app/master-data/payment-terms/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:payment-term:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:payment-term:edit" },
      });
    }
  },
  component: NewPaymentTermRoute,
});

function NewPaymentTermRoute() {
  return <PaymentTermFormPage canEdit />;
}
