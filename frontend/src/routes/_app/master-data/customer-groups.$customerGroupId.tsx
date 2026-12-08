import { createFileRoute } from "@tanstack/react-router";

import { CustomerGroupFormPage } from "@/features/partners/customer-group-form-page";

export const Route = createFileRoute(
  "/_app/master-data/customer-groups/$customerGroupId",
)({
  component: EditCustomerGroupRoute,
});

function EditCustomerGroupRoute() {
  const { customerGroupId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerGroupFormPage
      customerGroupId={customerGroupId}
      canEdit={auth.hasPermission(session, "partners:customer-group:edit")}
    />
  );
}
