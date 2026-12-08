import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/vat-codes")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "accounting:vat:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:vat:view" },
      });
    }
  },
  component: VatCodesLayout,
});

function VatCodesLayout() {
  return <Outlet />;
}
