import { createFileRoute } from "@tanstack/react-router";

import { RecurringFormPage } from "@/features/ledger/recurring-form-page";

export const Route = createFileRoute("/_app/finance/recurring/$recurringId")({
  component: EditRecurringRoute,
});

function EditRecurringRoute() {
  const { recurringId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <RecurringFormPage
      recurringId={recurringId}
      canEdit={auth.hasPermission(session, "accounting:recurring:edit")}
    />
  );
}
