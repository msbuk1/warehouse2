import { createFileRoute } from "@tanstack/react-router";

import { AccountListPage } from "@/features/ledger/account-list-page";

export const Route = createFileRoute("/_app/finance/accounts/")({
  component: AccountsRoute,
});

function AccountsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <AccountListPage
      canEdit={auth.hasPermission(session, "accounting:account:edit")}
    />
  );
}
