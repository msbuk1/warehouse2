import { createFileRoute } from "@tanstack/react-router";

import { CustomerListPage } from "@/features/partners/customer-list-page";

export const Route = createFileRoute("/_app/master-data/customers/")({
  component: CustomersRoute,
});

function CustomersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerListPage
      canEdit={auth.hasPermission(session, "partners:customer:edit")}
    />
  );
}
