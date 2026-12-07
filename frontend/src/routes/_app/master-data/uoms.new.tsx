import { createFileRoute, redirect } from "@tanstack/react-router";

import { UomFormPage } from "@/features/master-data/uom-form-page";

export const Route = createFileRoute("/_app/master-data/uoms/new")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "catalog:uom:edit")) {
      throw redirect({
        to: "/denied",
        search: { scope: "catalog:uom:edit" },
      });
    }
  },
  component: NewUomRoute,
});

function NewUomRoute() {
  return <UomFormPage canEdit />;
}
