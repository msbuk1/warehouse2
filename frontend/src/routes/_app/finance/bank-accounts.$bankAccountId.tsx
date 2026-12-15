import { createFileRoute } from "@tanstack/react-router";

import { BankAccountFormPage } from "@/features/banking/bank-account-form-page";

export const Route = createFileRoute(
  "/_app/finance/bank-accounts/$bankAccountId",
)({
  component: EditBankAccountRoute,
});

function EditBankAccountRoute() {
  const { bankAccountId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <BankAccountFormPage
      bankAccountId={bankAccountId}
      canEdit={auth.hasPermission(session, "accounting:bank:edit")}
      canReveal={auth.hasPermission(session, "accounting:bank:reveal")}
    />
  );
}
