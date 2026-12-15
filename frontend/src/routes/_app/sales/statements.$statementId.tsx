import { createFileRoute } from "@tanstack/react-router";

import { StatementDetailPage } from "@/features/credit-control/statement-detail-page";

export const Route = createFileRoute("/_app/sales/statements/$statementId")({
  component: StatementDetailRoute,
});

function StatementDetailRoute() {
  const { statementId } = Route.useParams();
  return <StatementDetailPage statementId={statementId} />;
}
