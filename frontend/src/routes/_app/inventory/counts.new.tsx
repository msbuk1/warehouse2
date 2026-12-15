import { createFileRoute, redirect } from "@tanstack/react-router";

import { CountCreatePage } from "@/features/counts/count-create-page";

export const Route = createFileRoute("/_app/inventory/counts/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:count:create")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:count:create" },
      });
    }
  },
  component: CountCreateRoute,
});

function CountCreateRoute() {
  return <CountCreatePage />;
}
