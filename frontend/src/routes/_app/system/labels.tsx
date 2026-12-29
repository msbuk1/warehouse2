import { createFileRoute, redirect } from "@tanstack/react-router";

import { LabelsPage } from "@/features/labels/labels-page";

export const Route = createFileRoute("/_app/system/labels")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "labels:manage")) {
      throw redirect({ to: "/denied", search: { scope: "labels:manage" } });
    }
  },
  component: LabelsPage,
});
