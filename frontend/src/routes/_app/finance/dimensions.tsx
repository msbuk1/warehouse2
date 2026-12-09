import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/dimensions")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:dimension:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:dimension:view" },
      });
    }
  },
  component: DimensionsLayout,
});

function DimensionsLayout() {
  return <Outlet />;
}
