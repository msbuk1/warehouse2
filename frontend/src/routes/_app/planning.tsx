import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import {
  FORECAST_VIEW_PERMISSION,
  POLICY_VIEW_PERMISSION,
  SUGGESTION_VIEW_PERMISSION,
} from "@/features/planning/constants";

export const Route = createFileRoute("/_app/planning")({
  beforeLoad: ({ context }) => {
    const hasAnyPlanningScope =
      context.auth.hasPermission(
        context.session,
        FORECAST_VIEW_PERMISSION,
      ) ||
      context.auth.hasPermission(
        context.session,
        SUGGESTION_VIEW_PERMISSION,
      ) ||
      context.auth.hasPermission(context.session, POLICY_VIEW_PERMISSION);
    if (!hasAnyPlanningScope) {
      throw redirect({
        to: "/denied",
        search: { scope: FORECAST_VIEW_PERMISSION },
      });
    }
  },
  component: PlanningLayout,
});

function PlanningLayout() {
  return <Outlet />;
}
