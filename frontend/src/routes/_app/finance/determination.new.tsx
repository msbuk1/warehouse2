import { createFileRoute, redirect } from "@tanstack/react-router";

import { DeterminationFormPage } from "@/features/ledger/determination-form-page";

export const Route = createFileRoute("/_app/finance/determination/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:determination:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:determination:edit" },
      });
    }
  },
  component: NewDeterminationRuleRoute,
});

function NewDeterminationRuleRoute() {
  return <DeterminationFormPage canEdit />;
}
