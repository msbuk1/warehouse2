import { createFileRoute, redirect } from "@tanstack/react-router";

import { BreakGlassPage } from "@/features/identity/break-glass-page";

export const Route = createFileRoute("/_app/admin/break-glass")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:break_glass:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:break_glass:view" },
      });
    }
  },
  component: BreakGlassRoute,
});

function BreakGlassRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <BreakGlassPage
      canRequest={auth.hasPermission(session, "identity:break_glass:request")}
    />
  );
}
