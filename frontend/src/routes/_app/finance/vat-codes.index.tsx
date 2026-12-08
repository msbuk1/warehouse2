import { createFileRoute } from "@tanstack/react-router";

import { VatCodesPage } from "@/features/ledger/vat-codes-page";

export const Route = createFileRoute("/_app/finance/vat-codes/")({
  component: VatCodesRoute,
});

function VatCodesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <VatCodesPage
      canEdit={auth.hasPermission(session, "accounting:vat:edit")}
    />
  );
}
