import { createFileRoute, redirect } from "@tanstack/react-router";

import { UserFormPage } from "@/features/identity/user-form-page";

export const Route = createFileRoute("/_app/admin/users/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:users:manage")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:users:manage" },
      });
    }
  },
  component: NewUserRoute,
});

function NewUserRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <UserFormPage
      canManage
      canGrant={auth.hasPermission(session, "identity:grants:manage")}
      canViewRoles={auth.hasPermission(session, "identity:roles:view")}
    />
  );
}
