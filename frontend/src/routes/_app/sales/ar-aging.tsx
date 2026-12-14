import { createFileRoute, redirect } from "@tanstack/react-router";

import { AgingPage } from "@/features/sales-invoicing/aging-page";

export const Route = createFileRoute("/_app/sales/ar-aging")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "sales:invoice:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "sales:invoice:view" },
      });
    }
  },
  component: AgingPage,
});
