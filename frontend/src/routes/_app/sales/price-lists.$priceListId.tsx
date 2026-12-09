import { createFileRoute } from "@tanstack/react-router";

import { PriceListFormPage } from "@/features/pricing/price-list-form-page";

export const Route = createFileRoute("/_app/sales/price-lists/$priceListId")({
  component: EditPriceListRoute,
});

function EditPriceListRoute() {
  const { priceListId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <PriceListFormPage
      priceListId={priceListId}
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
