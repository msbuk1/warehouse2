import { createFileRoute } from "@tanstack/react-router";

import { LotDetailPage } from "@/features/inventory/lot-detail-page";

export const Route = createFileRoute("/_app/inventory/lots/$lotId")({
  component: LotDetailRoute,
});

function LotDetailRoute() {
  const { auth, session } = Route.useRouteContext();
  const { lotId } = Route.useParams();
  return (
    <LotDetailPage
      lotId={lotId}
      canEdit={auth.hasPermission(session, "inventory:lot:edit")}
    />
  );
}
