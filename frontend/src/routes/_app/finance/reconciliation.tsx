import { createFileRoute, redirect } from "@tanstack/react-router";

import { ReconciliationPage } from "@/features/banking/reconciliation-page";

export const Route = createFileRoute("/_app/finance/reconciliation")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:reconciliation:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:reconciliation:view" },
      });
    }
  },
  component: ReconciliationRoute,
});

function ReconciliationRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ReconciliationPage
      canRun={auth.hasPermission(session, "accounting:reconciliation:run")}
      canFinalise={auth.hasPermission(
        session,
        "accounting:reconciliation:finalise",
      )}
    />
  );
}
