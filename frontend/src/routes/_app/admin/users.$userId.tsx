import { createFileRoute, redirect } from "@tanstack/react-router";

import { UserFormPage } from "@/features/identity/user-form-page";

export const Route = createFileRoute("/_app/admin/users/$userId")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:users:manage")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:users:manage" },
      });
    }
  },
  component: UserEditRoute,
});

function UserEditRoute() {
  const { userId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <UserFormPage
      userId={userId}
      canGrant={auth.hasPermission(session, "identity:grants:manage")}
    />
  );
}
