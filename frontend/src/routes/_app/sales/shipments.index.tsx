import { createFileRoute } from "@tanstack/react-router";

import { ShipmentListPage } from "@/features/fulfilment/shipment-list-page";

export const Route = createFileRoute("/_app/sales/shipments/")({
  component: ShipmentListPage,
});
