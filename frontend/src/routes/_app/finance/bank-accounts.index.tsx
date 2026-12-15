import { createFileRoute } from "@tanstack/react-router";

import { BankAccountListPage } from "@/features/banking/bank-account-list-page";

export const Route = createFileRoute("/_app/finance/bank-accounts/")({
  component: BankAccountsRoute,
});

function BankAccountsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <BankAccountListPage
      canEdit={auth.hasPermission(session, "accounting:bank:edit")}
      canReveal={auth.hasPermission(session, "accounting:bank:reveal")}
      canRunReconciliation={auth.hasPermission(
        session,
        "accounting:reconciliation:run",
      )}
    />
  );
}
