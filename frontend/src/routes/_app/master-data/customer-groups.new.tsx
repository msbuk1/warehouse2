import { createFileRoute, redirect } from "@tanstack/react-router";

import { CustomerGroupFormPage } from "@/features/partners/customer-group-form-page";

export const Route = createFileRoute("/_app/master-data/customer-groups/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "partners:customer-group:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:customer-group:edit" },
      });
    }
  },
  component: NewCustomerGroupRoute,
});

function NewCustomerGroupRoute() {
  return <CustomerGroupFormPage canEdit />;
}
