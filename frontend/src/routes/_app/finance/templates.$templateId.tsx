import { createFileRoute } from "@tanstack/react-router";

import { TemplateFormPage } from "@/features/ledger/template-form-page";

export const Route = createFileRoute("/_app/finance/templates/$templateId")({
  component: EditTemplateRoute,
});

function EditTemplateRoute() {
  const { templateId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <TemplateFormPage
      templateId={templateId}
      canEdit={auth.hasPermission(session, "accounting:template:edit")}
    />
  );
}
