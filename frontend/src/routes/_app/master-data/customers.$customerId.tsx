import { createFileRoute } from "@tanstack/react-router";

import { CustomerFormPage } from "@/features/partners/customer-form-page";

export const Route = createFileRoute(
  "/_app/master-data/customers/$customerId",
)({
  component: EditCustomerRoute,
});

function EditCustomerRoute() {
  const { customerId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerFormPage
      customerId={customerId}
      canEdit={auth.hasPermission(session, "partners:customer:edit")}
      canViewPaymentTerms={auth.hasPermission(
        session,
        "partners:payment-term:view",
      )}
      canViewCustomerGroups={auth.hasPermission(
        session,
        "partners:customer-group:view",
      )}
    />
  );
}
