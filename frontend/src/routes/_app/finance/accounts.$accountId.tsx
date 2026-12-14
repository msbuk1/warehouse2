import { createFileRoute } from "@tanstack/react-router";

import { AccountFormPage } from "@/features/ledger/account-form-page";

export const Route = createFileRoute("/_app/finance/accounts/$accountId")({
  component: EditAccountRoute,
});

function EditAccountRoute() {
  const { accountId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <AccountFormPage
      accountId={accountId}
      canEdit={auth.hasPermission(session, "accounting:account:edit")}
      canViewBalance={auth.hasPermission(
        session,
        "accounting:account:view",
      )}
    />
  );
}
