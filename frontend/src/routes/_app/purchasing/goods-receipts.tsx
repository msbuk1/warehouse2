import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/purchasing/goods-receipts")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "purchasing:receipt:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "purchasing:receipt:view" },
      });
    }
  },
  component: GoodsReceiptsLayout,
});

function GoodsReceiptsLayout() {
  return <Outlet />;
}
