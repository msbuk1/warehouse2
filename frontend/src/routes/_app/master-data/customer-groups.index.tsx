import { createFileRoute } from "@tanstack/react-router";

import { CustomerGroupListPage } from "@/features/partners/customer-group-list-page";

export const Route = createFileRoute("/_app/master-data/customer-groups/")({
  component: CustomerGroupsRoute,
});

function CustomerGroupsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerGroupListPage
      canEdit={auth.hasPermission(session, "partners:customer-group:edit")}
    />
  );
}
