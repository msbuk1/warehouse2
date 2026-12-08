import { createFileRoute, redirect } from "@tanstack/react-router";

import { FilesSearchPage } from "@/features/attachments/files-search-page";

export const Route = createFileRoute("/_app/files")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "documents:attachment:view")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "documents:attachment:view" },
      });
    }
  },
  component: FilesRoute,
});

function FilesRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <FilesSearchPage
      canUpload={auth.hasPermission(session, "documents:attachment:upload")}
    />
  );
}
