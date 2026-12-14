import { createFileRoute } from "@tanstack/react-router";

import { SalesOrderListPage } from "@/features/sales/sales-order-list-page";

export const Route = createFileRoute("/_app/sales/sales-orders/")({
  component: SalesOrdersRoute,
});

function SalesOrdersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SalesOrderListPage
      canCreate={auth.hasPermission(session, "sales:order:create")}
    />
  );
}
