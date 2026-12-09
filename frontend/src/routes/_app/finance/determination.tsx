import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/determination")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:determination:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:determination:view" },
      });
    }
  },
  component: DeterminationLayout,
});

function DeterminationLayout() {
  return <Outlet />;
}
