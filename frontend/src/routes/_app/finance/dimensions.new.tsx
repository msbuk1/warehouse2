import { createFileRoute, redirect } from "@tanstack/react-router";

import { DimensionFormPage } from "@/features/ledger/dimension-form-page";

export const Route = createFileRoute("/_app/finance/dimensions/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:dimension:edit",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:dimension:edit" },
      });
    }
  },
  component: NewDimensionRoute,
});

function NewDimensionRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <DimensionFormPage
      canEdit
      canViewValues={auth.hasPermission(
        session,
        "accounting:dimension:value:view",
      )}
      canEditValues={auth.hasPermission(
        session,
        "accounting:dimension:value:edit",
      )}
    />
  );
}
