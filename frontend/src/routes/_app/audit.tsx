import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuditPage } from "@/features/identity/audit-page";

export const Route = createFileRoute("/_app/audit")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "audit:view")) {
      throw redirect({ to: "/denied", search: { scope: "audit:view" } });
    }
  },
  component: AuditPage,
});
