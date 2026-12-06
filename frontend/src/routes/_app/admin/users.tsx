import { createFileRoute, redirect } from "@tanstack/react-router";

import { UsersPage } from "@/features/identity/users-page";

export const Route = createFileRoute("/_app/admin/users")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:users:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:users:view" },
      });
    }
  },
  component: UsersRoute,
});

function UsersRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <UsersPage
      canManage={auth.hasPermission(session, "identity:users:manage")}
    />
  );
}
