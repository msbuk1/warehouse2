import { createFileRoute, redirect } from "@tanstack/react-router";

import { RecurringFormPage } from "@/features/ledger/recurring-form-page";

export const Route = createFileRoute("/_app/finance/recurring/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:recurring:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:recurring:edit" },
      });
    }
  },
  component: NewRecurringRoute,
});

function NewRecurringRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <RecurringFormPage
      canEdit={auth.hasPermission(session, "accounting:recurring:edit")}
    />
  );
}
