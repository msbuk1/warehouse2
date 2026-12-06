import { createFileRoute, redirect } from "@tanstack/react-router";

import { UserFormPage } from "@/features/identity/user-form-page";

export const Route = createFileRoute("/_app/admin/users/$userId")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:users:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:users:view" },
      });
    }
  },
  component: UserEditRoute,
});

function UserEditRoute() {
  const { userId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  const canManage = auth.hasPermission(session, "identity:users:manage");
  return (
    <UserFormPage
      userId={userId}
      canManage={canManage}
      canGrant={
        canManage && auth.hasPermission(session, "identity:grants:manage")
      }
      canViewRoles={auth.hasPermission(session, "identity:roles:view")}
    />
  );
}
