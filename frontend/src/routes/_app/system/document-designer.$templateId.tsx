import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/_app/system/document-designer/$templateId",
)({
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
});
