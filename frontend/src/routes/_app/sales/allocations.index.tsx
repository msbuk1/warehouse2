import { createFileRoute } from "@tanstack/react-router";

import { AllocationWorklistPage } from "@/features/fulfilment/allocation-worklist-page";

export const Route = createFileRoute("/_app/sales/allocations/")({
  component: AllocationWorklistPage,
});
