import { createFileRoute, redirect } from "@tanstack/react-router";

import { isAuthenticated } from "@/features/auth/auth-adapter";
import { QueryWriterPage } from "@/features/query-writer/query-writer-page";

export const Route = createFileRoute("/_app/query-writer")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "reports:query:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "reports:query:view" },
      });
    }
  },
  component: QueryWriterRoute,
});

function QueryWriterRoute() {
  const { auth, session } = Route.useRouteContext();
  const userId = isAuthenticated(session) ? session.user.id : "";
  return (
    <QueryWriterPage
      canRun={auth.hasPermission(session, "reports:query:run")}
      canSave={auth.hasPermission(session, "reports:query:save")}
      canManage={auth.hasPermission(session, "reports:query:manage")}
      userId={userId}
    />
  );
}
