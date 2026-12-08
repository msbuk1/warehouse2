import { createFileRoute, redirect } from "@tanstack/react-router";

import { VatCodeFormPage } from "@/features/ledger/vat-code-form-page";

export const Route = createFileRoute("/_app/finance/vat-codes/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "accounting:vat:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:vat:edit" },
      });
    }
  },
  component: NewVatCodeRoute,
});

function NewVatCodeRoute() {
  return <VatCodeFormPage canEdit />;
}
