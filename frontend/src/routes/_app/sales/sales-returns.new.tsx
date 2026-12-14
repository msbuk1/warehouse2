import { createFileRoute } from "@tanstack/react-router";

import { ReturnCreatePage } from "@/features/sales-invoicing/return-create-page";

export const Route = createFileRoute("/_app/sales/sales-returns/new")({
  component: SalesReturnNewRoute,
});

function SalesReturnNewRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReturnCreatePage
      canProcess={auth.hasPermission(session, "sales:return:process")}
    />
  );
}
