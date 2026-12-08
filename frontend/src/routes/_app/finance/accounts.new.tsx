import { createFileRoute, redirect } from "@tanstack/react-router";

import { AccountFormPage } from "@/features/ledger/account-form-page";

export const Route = createFileRoute("/_app/finance/accounts/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:account:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:account:edit" },
      });
    }
  },
  component: NewAccountRoute,
});

function NewAccountRoute() {
  return <AccountFormPage canEdit />;
}
