import { createFileRoute, redirect } from "@tanstack/react-router";

import { TemplateListPage } from "@/features/documents/template-list-page";

export const Route = createFileRoute("/_app/system/document-designer/")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "documents:design:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "documents:design:edit" },
      });
    }
  },
  component: TemplateListPage,
});
