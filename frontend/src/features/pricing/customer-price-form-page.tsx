import { PriceListFormPage } from "./price-list-form-page";

export interface CustomerPriceFormPageProps {
  customerPriceId?: string;
  canEdit: boolean;
}

/**
 * Customer price structures reuse the unified price-list hierarchy editor
 * (feature 31); the route id is a unified price-list id with kind CUSTOMER.
 */
export function CustomerPriceFormPage({
  customerPriceId,
  canEdit,
}: CustomerPriceFormPageProps) {
  return (
    <PriceListFormPage
      priceListId={customerPriceId}
      canEdit={canEdit}
      kind="CUSTOMER"
    />
  );
}
