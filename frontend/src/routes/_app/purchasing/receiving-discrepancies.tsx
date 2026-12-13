import { createFileRoute, redirect } from "@tanstack/react-router";

import { ReceivingDiscrepancyListPage } from "@/features/purchasing/receiving-discrepancy-list-page";

export const Route = createFileRoute("/_app/purchasing/receiving-discrepancies")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:receipt:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:receipt:view" },
      });
    }
  },
  component: ReceivingDiscrepanciesRoute,
});

function ReceivingDiscrepanciesRoute() {
  return <ReceivingDiscrepancyListPage />;
}
