import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/purchase-returns")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:return:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:return:view" },
      });
    }
  },
  component: PurchaseReturnsLayout,
});

function PurchaseReturnsLayout() {
  return <Outlet />;
}
