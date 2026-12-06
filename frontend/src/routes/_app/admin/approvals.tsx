import { createFileRoute, redirect } from "@tanstack/react-router";

import { ApprovalsPage } from "@/features/identity/approvals-page";

export const Route = createFileRoute("/_app/admin/approvals")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "approvals:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "approvals:view" },
      });
    }
  },
  component: ApprovalsRoute,
});

function ApprovalsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <ApprovalsPage canDecide={auth.hasPermission(session, "approvals:decide")} />
  );
}
