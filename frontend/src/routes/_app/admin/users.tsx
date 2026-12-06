import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/admin/users")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "identity:users:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "identity:users:view" },
      });
    }
  },
  component: UsersLayout,
});

function UsersLayout() {
  return <Outlet />;
}
