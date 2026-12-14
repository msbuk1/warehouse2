import { createFileRoute } from "@tanstack/react-router";

import { ReturnDetailPage } from "@/features/sales-invoicing/return-detail-page";

export const Route = createFileRoute("/_app/sales/sales-returns/$salesReturnId")({
  component: SalesReturnDetailRoute,
});

function SalesReturnDetailRoute() {
  const { salesReturnId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <ReturnDetailPage
      salesReturnId={salesReturnId}
      canProcess={auth.hasPermission(session, "sales:return:process")}
    />
  );
}
