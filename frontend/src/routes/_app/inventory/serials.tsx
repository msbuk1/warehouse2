import { createFileRoute, redirect } from "@tanstack/react-router";

import { SerialLookupPage } from "@/features/inventory/serial-lookup-page";

export const Route = createFileRoute("/_app/inventory/serials")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "inventory:lot:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:lot:view" },
      });
    }
  },
  component: SerialLookupPage,
});
