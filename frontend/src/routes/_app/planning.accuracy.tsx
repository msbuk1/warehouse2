import { createFileRoute } from "@tanstack/react-router";

import { AccuracyPage } from "@/features/planning/accuracy-page";

export const Route = createFileRoute("/_app/planning/accuracy")({
  component: AccuracyRoute,
});

function AccuracyRoute() {
  return <AccuracyPage />;
}
