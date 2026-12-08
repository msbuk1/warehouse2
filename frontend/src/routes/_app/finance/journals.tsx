import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/journals")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:journal:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:journal:view" },
      });
    }
  },
  component: JournalsLayout,
});

function JournalsLayout() {
  return <Outlet />;
}
