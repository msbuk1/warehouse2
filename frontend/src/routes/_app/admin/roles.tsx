import { createFileRoute, redirect } from "@tanstack/react-router";

import { RolesPage } from "@/features/identity/roles-page";

export const Route = createFileRoute("/_app/admin/roles")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:roles:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:roles:view" },
      });
    }
  },
  component: RolesRoute,
});

function RolesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <RolesPage
      canManage={auth.hasPermission(session, "identity:roles:manage")}
    />
  );
}
