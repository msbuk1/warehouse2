import { createFileRoute, redirect } from "@tanstack/react-router";

import { FulfilmentMethodFormPage } from "@/features/fulfilment-methods/form-page";

export const Route = createFileRoute(
  "/_app/master-data/fulfilment-methods/new",
)({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "sales:fulfilment-method:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:fulfilment-method:edit" },
      });
    }
  },
  component: NewFulfilmentMethodRoute,
});

function NewFulfilmentMethodRoute() {
  return <FulfilmentMethodFormPage canEdit />;
}
