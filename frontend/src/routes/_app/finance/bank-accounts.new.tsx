import { createFileRoute, redirect } from "@tanstack/react-router";

import { BankAccountFormPage } from "@/features/banking/bank-account-form-page";

export const Route = createFileRoute("/_app/finance/bank-accounts/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "accounting:bank:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:bank:edit" },
      });
    }
  },
  component: NewBankAccountRoute,
});

function NewBankAccountRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <BankAccountFormPage
      canEdit
      canReveal={auth.hasPermission(session, "accounting:bank:reveal")}
    />
  );
}
