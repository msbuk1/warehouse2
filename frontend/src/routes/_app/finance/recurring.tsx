import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/finance/recurring")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:recurring:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:recurring:view" },
      });
    }
  },
  component: RecurringLayout,
});

function RecurringLayout() {
  return <Outlet />;
}
