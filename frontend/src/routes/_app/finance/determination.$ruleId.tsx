import { createFileRoute } from "@tanstack/react-router";

import { DeterminationFormPage } from "@/features/ledger/determination-form-page";

export const Route = createFileRoute("/_app/finance/determination/$ruleId")({
  component: EditDeterminationRuleRoute,
});

function EditDeterminationRuleRoute() {
  const { ruleId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <DeterminationFormPage
      ruleId={ruleId}
      canEdit={auth.hasPermission(session, "accounting:determination:edit")}
    />
  );
}
