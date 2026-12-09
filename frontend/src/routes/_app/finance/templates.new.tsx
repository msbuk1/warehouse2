import { createFileRoute, redirect } from "@tanstack/react-router";

import { TemplateFormPage } from "@/features/ledger/template-form-page";

export const Route = createFileRoute("/_app/finance/templates/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:template:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:template:edit" },
      });
    }
  },
  component: NewTemplateRoute,
});

function NewTemplateRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <TemplateFormPage
      canEdit={auth.hasPermission(session, "accounting:template:edit")}
    />
  );
}
