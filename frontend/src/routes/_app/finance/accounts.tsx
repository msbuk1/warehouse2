import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/accounts")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:account:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:account:view" },
      });
    }
  },
  component: AccountsLayout,
});

function AccountsLayout() {
  return <Outlet />;
}
