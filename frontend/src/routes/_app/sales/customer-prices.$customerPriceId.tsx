import { createFileRoute } from "@tanstack/react-router";

import { CustomerPriceFormPage } from "@/features/pricing/customer-price-form-page";

export const Route = createFileRoute(
  "/_app/sales/customer-prices/$customerPriceId",
)({
  component: EditCustomerPriceRoute,
});

function EditCustomerPriceRoute() {
  const { customerPriceId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerPriceFormPage
      customerPriceId={customerPriceId}
      canEdit={auth.hasPermission(session, "sales:pricing:edit")}
    />
  );
}
