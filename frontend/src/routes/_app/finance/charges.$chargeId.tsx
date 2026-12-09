import { createFileRoute } from "@tanstack/react-router";

import { ChargeFormPage } from "@/features/charges/charge-form-page";

export const Route = createFileRoute("/_app/finance/charges/$chargeId")({
  component: EditChargeRoute,
});

function EditChargeRoute() {
  const { chargeId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ChargeFormPage
      chargeId={chargeId}
      canEdit={auth.hasPermission(session, "charges:definition:edit")}
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
      canEditPostingAccount={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
      canOverrideCharges={auth.hasPermission(session, "charges:override")}
    />
  );
}
