import { createFileRoute } from "@tanstack/react-router";

import { UsersPage } from "@/features/identity/users-page";

export const Route = createFileRoute("/_app/admin/users/")({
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
