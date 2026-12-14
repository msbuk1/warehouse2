import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/sales-invoices")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:invoice:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:invoice:view" },
      });
    }
  },
  component: SalesInvoicesLayout,
});

function SalesInvoicesLayout() {
  return <Outlet />;
}
