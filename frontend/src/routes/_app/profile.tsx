import { createFileRoute } from "@tanstack/react-router";

import { ProfilePage } from "@/features/profile/profile-page";

/** Open to every signed-in user: it shows and changes only their own record. */
export const Route = createFileRoute("/_app/profile")({
  component: ProfileRoute,
});

function ProfileRoute() {
  const { session } = Route.useRouteContext();
  return <ProfilePage user={session.user} />;
}
