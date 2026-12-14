import { createFileRoute } from "@tanstack/react-router";

import { ReturnsListPage } from "@/features/sales-invoicing/returns-list-page";

export const Route = createFileRoute("/_app/sales/sales-returns/")({
  component: SalesReturnsRoute,
});

function SalesReturnsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReturnsListPage
      canCreate={auth.hasPermission(session, "sales:return:process")}
    />
  );
}
