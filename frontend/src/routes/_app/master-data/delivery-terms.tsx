import { createFileRoute, redirect } from "@tanstack/react-router";

import { DeliveryTermsPage } from "@/features/partners/delivery-terms-page";

export const Route = createFileRoute("/_app/master-data/delivery-terms")({
  beforeLoad: ({ context }) => {
    if (!context.auth.hasPermission(context.session, "partners:supplier:view")) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:supplier:view" },
      });
    }
  },
  component: DeliveryTermsRoute,
});

function DeliveryTermsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <DeliveryTermsPage
      canEdit={auth.hasPermission(session, "partners:supplier:edit")}
    />
  );
}
