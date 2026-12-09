import { createFileRoute, redirect } from "@tanstack/react-router";

import { SimulatePage } from "@/features/ledger/simulate-page";

export const Route = createFileRoute("/_app/finance/simulate")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:determination:simulate",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:determination:simulate" },
      });
    }
  },
  component: SimulateRoute,
});

function SimulateRoute() {
  return <SimulatePage />;
}
