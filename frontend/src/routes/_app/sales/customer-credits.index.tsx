import { createFileRoute } from "@tanstack/react-router";

import { CustomerCreditListPage } from "@/features/sales-invoicing/customer-credit-list-page";

export const Route = createFileRoute("/_app/sales/customer-credits/")({
  component: CustomerCreditsRoute,
});

function CustomerCreditsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerCreditListPage
      canApply={auth.hasPermission(session, "finance:receipt:post")}
    />
  );
}
