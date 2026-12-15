import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/bank-accounts")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "accounting:bank:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:bank:view" },
      });
    }
  },
  component: BankAccountsLayout,
});

function BankAccountsLayout() {
  return <Outlet />;
}
