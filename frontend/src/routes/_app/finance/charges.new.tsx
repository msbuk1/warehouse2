import { createFileRoute, redirect } from "@tanstack/react-router";

import { ChargeFormPage } from "@/features/charges/charge-form-page";

export const Route = createFileRoute("/_app/finance/charges/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "charges:definition:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "charges:definition:edit" },
      });
    }
  },
  component: NewChargeRoute,
});

function NewChargeRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ChargeFormPage
      canEdit
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
      canEditPostingAccount={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
      canOverrideCharges={auth.hasPermission(session, "charges:override")}
    />
  );
}
