import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/templates")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:template:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:template:view" },
      });
    }
  },
  component: TemplatesLayout,
});

function TemplatesLayout() {
  return <Outlet />;
}
