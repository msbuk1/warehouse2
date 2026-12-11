import { createLazyFileRoute } from "@tanstack/react-router";

import { DesignerPage } from "@/features/documents/designer-page";

export const Route = createLazyFileRoute(
  "/_app/system/document-designer/$templateId",
)({
  component: DesignerRoute,
});

function DesignerRoute() {
  const { templateId } = Route.useParams();
  return <DesignerPage templateId={templateId} />;
}
