import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/sales/credit-notes")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:invoice:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:invoice:view" },
      });
    }
  },
  component: CreditNotesLayout,
});

function CreditNotesLayout() {
  return <Outlet />;
}
