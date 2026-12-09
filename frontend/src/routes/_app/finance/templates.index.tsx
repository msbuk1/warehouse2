import { createFileRoute } from "@tanstack/react-router";

import { TemplateListPage } from "@/features/ledger/template-list-page";

export const Route = createFileRoute("/_app/finance/templates/")({
  component: TemplatesRoute,
});

function TemplatesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <TemplateListPage
      canEdit={auth.hasPermission(session, "accounting:template:edit")}
    />
  );
}
