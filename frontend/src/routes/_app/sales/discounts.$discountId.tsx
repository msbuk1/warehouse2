import { createFileRoute } from "@tanstack/react-router";

import { DiscountFormPage } from "@/features/pricing/discount-form-page";

export const Route = createFileRoute("/_app/sales/discounts/$discountId")({
  component: EditDiscountRoute,
});

function EditDiscountRoute() {
  const { discountId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <DiscountFormPage
      discountId={discountId}
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
