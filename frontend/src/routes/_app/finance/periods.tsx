import { createFileRoute, redirect } from "@tanstack/react-router";

import { PeriodsPage } from "@/features/ledger/periods-page";

export const Route = createFileRoute("/_app/finance/periods")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:settings:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:settings:view" },
      });
    }
  },
  component: PeriodsRoute,
});

function PeriodsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <PeriodsPage
      canEditSettings={auth.hasPermission(
        session,
        "accounting:settings:edit",
      )}
      canClosePeriod={auth.hasPermission(
        session,
        "accounting:period:close",
      )}
      canReopenPeriod={auth.hasPermission(
        session,
        "accounting:period:reopen",
      )}
      canCloseYear={auth.hasPermission(
        session,
        "accounting:fiscalyear:close",
      )}
    />
  );
}
