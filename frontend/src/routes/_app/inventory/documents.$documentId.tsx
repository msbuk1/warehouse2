import { createFileRoute, redirect } from "@tanstack/react-router";

import { StockDocumentDetailPage } from "@/features/inventory/stock-document-detail-page";

export const Route = createFileRoute("/_app/inventory/documents/$documentId")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:stock:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:stock:view" },
      });
    }
  },
  component: StockDocumentRoute,
});

function StockDocumentRoute() {
  const { auth, session } = Route.useRouteContext();
  const { documentId } = Route.useParams();
  return (
    <StockDocumentDetailPage
      documentId={documentId}
      canReverse={
        auth.hasPermission(session, "inventory:stock:post") ||
        auth.hasPermission(session, "inventory:stock:adjust")
      }
    />
  );
}
