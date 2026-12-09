import { createFileRoute, redirect } from "@tanstack/react-router";

import { WorkbenchPage } from "@/features/ledger/workbench-page";

export const Route = createFileRoute("/_app/finance/workbench")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:recurring:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:recurring:view" },
      });
    }
  },
  component: WorkbenchRoute,
});

function WorkbenchRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <WorkbenchPage
      canEditLines={auth.hasPermission(session, "accounting:recurring:edit")}
      canPost={auth.hasPermission(session, "accounting:recurring:post")}
      canSkip={auth.hasPermission(session, "accounting:recurring:skip")}
      canCancelReversal={
        auth.hasPermission(session, "accounting:recurring:post") ||
        auth.hasPermission(session, "accounting:period:reopen")
      }
    />
  );
}
