import { createFileRoute, redirect } from "@tanstack/react-router";

import { LoadCentrePage } from "@/features/imports/load-centre-page";

export const Route = createFileRoute("/_app/system/data-load")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "imports:run")) {
      throw redirect({ to: "/denied", search: { scope: "imports:run" } });
    }
  },
  component: LoadCentrePage,
});
