import { createFileRoute } from "@tanstack/react-router";

import { VatCodeFormPage } from "@/features/ledger/vat-code-form-page";

export const Route = createFileRoute("/_app/finance/vat-codes/$vatCodeId")({
  component: EditVatCodeRoute,
});

function EditVatCodeRoute() {
  const { vatCodeId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <VatCodeFormPage
      vatCodeId={vatCodeId}
      canEdit={auth.hasPermission(session, "accounting:vat:edit")}
      canViewPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:view",
      )}
      canEditPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
    />
  );
}
