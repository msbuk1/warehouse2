import { createFileRoute } from "@tanstack/react-router";

import { PoliciesPage } from "@/features/credit-control/policies-page";

export const Route = createFileRoute("/_app/sales/credit-control/policies")({
  component: CreditControlPoliciesRoute,
});

function CreditControlPoliciesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PoliciesPage
      canManage={auth.hasPermission(session, "sales:creditcontrol:manage")}
    />
  );
}
